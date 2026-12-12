import type { Region } from "@warmbuild/backend/tenants";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { type Env, ExecutionCtx, WorkerEnv } from "./env.ts";

const DAY = 24 * 60 * 60 * 1000;
// A KV entry (and its bundle) older than this is a miss: R2 deletes everything under `t/` after
// 14 days, and an object older than 7 days is uploaded again when a writer puts it, so every
// object an entry younger than 7 days names is still there.
export const KV_MAX_AGE = 7 * DAY;
export const OBJECT_REFRESH_AGE = 7 * DAY;

const EDGE_OBJECT_SECONDS = 7 * 24 * 60 * 60;
const EDGE_BUNDLE_SECONDS = 24 * 60 * 60;

export type Source = "edge" | "r2" | "r2-remote";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  cause: Schema.Defect(),
}) {}

export interface Found {
  readonly bytes: Uint8Array;
  readonly source: Source;
}

export interface Lookup {
  readonly found: Option.Option<Found>;
  // R2 reads it took: one per region asked.
  readonly reads: number;
}

// Objects (`o`, and `z` as their writer packed them), entries (`k`), bundles (`b`) and a
// repository's lists (`l`).
export type Kind = "o" | "z" | "k" | "b" | "l";
export type ObjectKind = "o" | "z";
// What a writer may replace: never in the edge cache, never copied between regions.
export type MutableKind = "k" | "l";
const isObjectKind = (kind: Kind): kind is ObjectKind => kind === "o" || kind === "z";
const isMutableKind = (kind: Kind): kind is MutableKind => kind === "k" || kind === "l";

export const storeKey = (tenantId: string, kind: Kind, hex: string) =>
  `t/${tenantId}/${kind}/${hex}`;

// Which bucket serves a request first: the one on the caller's continent when the tenant has it,
// else the tenant's first region. The others follow in the tenant's order.
const continentRegion: Record<string, Region> = { NA: "enam", EU: "weur", AS: "apac", OC: "oc" };

export const orderRegions = (
  regions: ReadonlyArray<Region>,
  continent: string | undefined,
): ReadonlyArray<Region> => {
  const near = continent ? continentRegion[continent] : undefined;
  if (!near || !regions.includes(near)) return regions;
  return [near, ...regions.filter((r) => r !== near)];
};

export const bucketFor = (env: Env, region: Region): R2Bucket | undefined =>
  (env as unknown as Record<string, R2Bucket | undefined>)[`STORE_${region.toUpperCase()}`];

// Where one request reads and writes: a tenant and its regions, nearest first.
export interface Scope {
  readonly tenantId: string;
  readonly regions: ReadonlyArray<Region>;
}

// The edge cache is per colo and holds immutable things only: objects (content-addressed) and
// bundles (checked object by object by the reader). Its key carries the tenant, like the R2 key.
const edgeUrl = (key: string) => `https://edge.warmbuild.internal/${key}`;

export class ObjectStore extends Context.Service<
  ObjectStore,
  {
    readonly get: (scope: Scope, kind: Kind, hex: string) => Effect.Effect<Lookup, StoreError>;
    // Puts an object unless a fresh copy is there. Answers whether it wrote.
    readonly putObject: (
      scope: Scope,
      kind: ObjectKind,
      hex: string,
      bytes: Uint8Array,
    ) => Effect.Effect<boolean, StoreError>;
    readonly put: (
      scope: Scope,
      kind: MutableKind | "b",
      hex: string,
      bytes: Uint8Array,
    ) => Effect.Effect<void, StoreError>;
  }
>()("warmbuild/ObjectStore") {
  static readonly layer = Layer.effect(
    ObjectStore,
    Effect.gen(function* () {
      const env = yield* WorkerEnv;
      const edge: Cache | undefined = typeof caches === "undefined" ? undefined : caches.default;
      const attempt = <A>(f: () => Promise<A>) =>
        Effect.tryPromise({ try: f, catch: (cause) => new StoreError({ cause }) });

      const later = (p: Promise<unknown>) =>
        Effect.gen(function* () {
          const ctx = yield* Effect.serviceOption(ExecutionCtx);
          if (Option.isSome(ctx)) ctx.value.waitUntil(p);
          else yield* Effect.promise(() => p);
        });

      const edgePut = (key: string, bytes: Uint8Array, seconds: number) =>
        edge
          ? later(
              edge
                .put(
                  edgeUrl(key),
                  new Response(bytes, {
                    headers: {
                      "cache-control": `public, max-age=${seconds}, immutable`,
                      "content-type": "application/octet-stream",
                    },
                  }),
                )
                .catch(() => undefined),
            )
          : Effect.void;

      const edgeGet = (key: string) =>
        edge
          ? attempt(async () => {
              const hit = await edge.match(edgeUrl(key));
              return hit ? new Uint8Array(await hit.arrayBuffer()) : undefined;
            }).pipe(Effect.orElseSucceed(() => undefined))
          : Effect.succeed(undefined);

      const buckets = (scope: Scope) =>
        scope.regions.flatMap((region) => {
          const bucket = bucketFor(env, region);
          return bucket ? [{ region, bucket }] : [];
        });

      const home = (scope: Scope) => {
        const first = buckets(scope)[0];
        return first
          ? Effect.succeed(first.bucket)
          : Effect.fail(new StoreError({ cause: new Error("no store region") }));
      };

      const readFrom = (bucket: R2Bucket, key: string, kind: Kind) =>
        Effect.gen(function* () {
          const object = yield* attempt(() => bucket.get(key));
          if (!object) return undefined;
          if (!isObjectKind(kind) && Date.now() - object.uploaded.getTime() > KV_MAX_AGE) {
            yield* attempt(() => object.body.cancel());
            return undefined;
          }
          return new Uint8Array(yield* attempt(() => object.arrayBuffer()));
        });

      return {
        get: (scope, kind, hex) =>
          Effect.gen(function* () {
            const key = storeKey(scope.tenantId, kind, hex);
            if (!isMutableKind(kind)) {
              const cached = yield* edgeGet(key);
              if (cached)
                return { found: Option.some<Found>({ bytes: cached, source: "edge" }), reads: 0 };
            }
            const all = buckets(scope);
            let reads = 0;
            for (const [i, { bucket }] of all.entries()) {
              reads++;
              const bytes = yield* readFrom(bucket, key, kind);
              if (!bytes) continue;
              if (!isMutableKind(kind))
                yield* edgePut(
                  key,
                  bytes,
                  isObjectKind(kind) ? EDGE_OBJECT_SECONDS : EDGE_BUNDLE_SECONDS,
                );
              // Lazy replication: an object or bundle found elsewhere is copied to the nearest
              // region. A bare KV entry is not: it may name objects that region lacks.
              if (i > 0 && !isMutableKind(kind))
                yield* later(all[0]!.bucket.put(key, bytes).catch(() => undefined));
              return {
                found: Option.some<Found>({ bytes, source: i === 0 ? "r2" : "r2-remote" }),
                reads,
              };
            }
            return { found: Option.none(), reads };
          }),
        putObject: (scope, kind, hex, bytes) =>
          Effect.gen(function* () {
            const bucket = yield* home(scope);
            const key = storeKey(scope.tenantId, kind, hex);
            const head = yield* attempt(() => bucket.head(key));
            if (head && Date.now() - head.uploaded.getTime() < OBJECT_REFRESH_AGE) return false;
            yield* attempt(() => bucket.put(key, bytes));
            yield* edgePut(key, bytes, EDGE_OBJECT_SECONDS);
            return true;
          }),
        put: (scope, kind, hex, bytes) =>
          Effect.gen(function* () {
            const bucket = yield* home(scope);
            const key = storeKey(scope.tenantId, kind, hex);
            yield* attempt(() => bucket.put(key, bytes));
            if (kind === "b") yield* edgePut(key, bytes, EDGE_BUNDLE_SECONDS);
          }),
      };
    }),
  );
}
