import type { Region } from "@warmbuild/backend/tenants";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { StoreBuckets } from "./bindings.ts";
import { ExecutionCtx } from "./execution-context.ts";

const DAY = 24 * 60 * 60 * 1000;
// A KV entry (and its bundle) older than this is a miss: R2 deletes everything under `t/` after
// 14 days, and an object older than 7 days is uploaded again when a writer puts it, so every
// object an entry younger than 7 days names is still there.
const KV_MAX_AGE = 7 * DAY;
const OBJECT_REFRESH_AGE = 7 * DAY;

const EDGE_OBJECT_SECONDS = 7 * 24 * 60 * 60;
const EDGE_BUNDLE_SECONDS = 24 * 60 * 60;

type Source = "edge" | "r2" | "r2-remote";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  cause: Schema.Defect(),
}) {}

interface Found {
  readonly bytes: Uint8Array;
  readonly source: Source;
}

interface Lookup {
  readonly found: Option.Option<Found>;
  readonly reads: number;
}

export type Kind = "o" | "z" | "k" | "b" | "l";
type ObjectKind = "o" | "z";
// What a writer may replace: never in the edge cache, never copied between regions.
type MutableKind = "k" | "l";
const isObjectKind = (kind: Kind): kind is ObjectKind => kind === "o" || kind === "z";
const isMutableKind = (kind: Kind): kind is MutableKind => kind === "k" || kind === "l";

const storeKey = (tenantId: string, kind: Kind, hex: string) => `t/${tenantId}/${kind}/${hex}`;

const continentRegion: Record<string, Region> = { NA: "enam", EU: "weur", AS: "apac", OC: "oc" };

export const orderRegions = (
  regions: ReadonlyArray<Region>,
  continent: string | undefined,
): ReadonlyArray<Region> => {
  const near = continent ? continentRegion[continent] : undefined;
  if (!near || !regions.includes(near)) return regions;
  return [near, ...regions.filter((r) => r !== near)];
};

export interface Scope {
  readonly tenantId: string;
  readonly regions: ReadonlyArray<Region>;
}

// Immutable things only: objects are content-addressed and readers check bundles object by object.
const edgeUrl = (key: string) => `https://edge.warmbuild.internal/${key}`;

const edgeSeconds = (kind: Kind) =>
  isObjectKind(kind) ? EDGE_OBJECT_SECONDS : EDGE_BUNDLE_SECONDS;

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new StoreError({ cause }) });

// Edge-cache writes and replication must not hold up the response: in a request the Worker keeps
// them running with waitUntil; outside one (tests) they are awaited.
const later = (promise: Promise<unknown>) =>
  Effect.gen(function* () {
    const ctx = yield* Effect.serviceOption(ExecutionCtx);
    if (Option.isSome(ctx)) ctx.value.waitUntil(promise);
    else yield* Effect.promise(() => promise);
  });

const edgeResponse = (bytes: Uint8Array, seconds: number) =>
  new Response(bytes, {
    headers: {
      "cache-control": `public, max-age=${seconds}, immutable`,
      "content-type": "application/octet-stream",
    },
  });

const edgePut = (edge: Cache | undefined, key: string, bytes: Uint8Array, seconds: number) => {
  if (!edge) return Effect.void;
  const write = edge.put(edgeUrl(key), edgeResponse(bytes, seconds)).catch(() => undefined);
  return later(write);
};

// Every object read starts here: the match and its body share one Promise boundary
// rather than resuming the fiber twice.
const edgeGet = (edge: Cache | undefined, key: string) => {
  if (!edge) return Effect.succeed(undefined);
  const match = attempt(async () => {
    const hit = await edge.match(edgeUrl(key));
    return hit ? new Uint8Array(await hit.arrayBuffer()) : undefined;
  });
  return match.pipe(Effect.orElseSucceed(() => undefined));
};

const edgeLookup = (edge: Cache | undefined, key: string, kind: Kind) =>
  isMutableKind(kind) ? Effect.succeed(undefined) : edgeGet(edge, key);

interface RegionBucket {
  readonly region: Region;
  readonly bucket: R2Bucket;
}

type RegionBuckets = Context.Service.Shape<typeof StoreBuckets>;

const bucketsOf = (stores: RegionBuckets, scope: Scope): ReadonlyArray<RegionBucket> =>
  scope.regions.flatMap((region) => {
    const bucket = stores[region];
    return bucket ? [{ region, bucket }] : [];
  });

const homeOf = (stores: RegionBuckets, scope: Scope) => {
  const [nearest] = bucketsOf(stores, scope);
  return nearest
    ? Effect.succeed(nearest.bucket)
    : Effect.fail(new StoreError({ cause: new Error("no store region") }));
};

const isTooOld = (object: R2Object, kind: Kind) =>
  !isObjectKind(kind) && Date.now() - object.uploaded.getTime() > KV_MAX_AGE;

const readFrom = (bucket: R2Bucket, key: string, kind: Kind) =>
  Effect.gen(function* () {
    const object = yield* attempt(() => bucket.get(key));
    if (!object) return undefined;
    if (isTooOld(object, kind)) {
      yield* attempt(() => object.body.cancel());
      return undefined;
    }
    return new Uint8Array(yield* attempt(() => object.arrayBuffer()));
  });

interface RegionHit {
  readonly bytes: Uint8Array;
  readonly index: number;
}

// Regions are read nearest first, one at a time, until one has the key.
const firstRegionWith = (all: ReadonlyArray<RegionBucket>, key: string, kind: Kind) =>
  Effect.gen(function* () {
    for (const [index, { bucket }] of all.entries()) {
      const bytes = yield* readFrom(bucket, key, kind);
      if (bytes) return Option.some<RegionHit>({ bytes, index });
    }
    return Option.none<RegionHit>();
  });

const keepFound = (
  edge: Cache | undefined,
  all: ReadonlyArray<RegionBucket>,
  kind: Kind,
  key: string,
  hit: RegionHit,
) =>
  Effect.gen(function* () {
    if (isMutableKind(kind)) return;
    yield* edgePut(edge, key, hit.bytes, edgeSeconds(kind));
    // Lazy replication: an object or bundle found elsewhere is copied to the nearest
    // region. A bare KV entry is not: it may name objects that region lacks.
    const [nearest] = all;
    if (hit.index > 0 && nearest) {
      yield* later(nearest.bucket.put(key, hit.bytes).catch(() => undefined));
    }
  });

const lookup = (
  stores: RegionBuckets,
  edge: Cache | undefined,
  scope: Scope,
  kind: Kind,
  hex: string,
) =>
  Effect.gen(function* () {
    const key = storeKey(scope.tenantId, kind, hex);
    const cached = yield* edgeLookup(edge, key, kind);
    if (cached) return { found: Option.some<Found>({ bytes: cached, source: "edge" }), reads: 0 };
    const all = bucketsOf(stores, scope);
    const hit = yield* firstRegionWith(all, key, kind);
    if (Option.isNone(hit)) return { found: Option.none<Found>(), reads: all.length };
    yield* keepFound(edge, all, kind, key, hit.value);
    const source: Source = hit.value.index === 0 ? "r2" : "r2-remote";
    return {
      found: Option.some<Found>({ bytes: hit.value.bytes, source }),
      reads: hit.value.index + 1,
    };
  });

export class ObjectStore extends Context.Service<
  ObjectStore,
  {
    readonly get: (scope: Scope, kind: Kind, hex: string) => Effect.Effect<Lookup, StoreError>;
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
      const stores = yield* StoreBuckets;
      const edge: Cache | undefined = typeof caches === "undefined" ? undefined : caches.default;
      return {
        get: (scope, kind, hex) => lookup(stores, edge, scope, kind, hex),
        putObject: (scope, kind, hex, bytes) =>
          Effect.gen(function* () {
            const bucket = yield* homeOf(stores, scope);
            const key = storeKey(scope.tenantId, kind, hex);
            const head = yield* attempt(() => bucket.head(key));
            if (head && Date.now() - head.uploaded.getTime() < OBJECT_REFRESH_AGE) return false;
            yield* attempt(() => bucket.put(key, bytes));
            yield* edgePut(edge, key, bytes, EDGE_OBJECT_SECONDS);
            return true;
          }),
        put: (scope, kind, hex, bytes) =>
          Effect.gen(function* () {
            const bucket = yield* homeOf(stores, scope);
            const key = storeKey(scope.tenantId, kind, hex);
            yield* attempt(() => bucket.put(key, bytes));
            if (kind === "b") yield* edgePut(edge, key, bytes, EDGE_BUNDLE_SECONDS);
          }),
      };
    }),
  );
}
