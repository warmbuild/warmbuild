import { createHash } from "node:crypto";
import { Protocol } from "@warmbuild/api";
import { Context, Deferred, Duration, Effect, Layer } from "effect";
import { LocalStore } from "./LocalStore.ts";
import { Remote } from "./Remote.ts";
import { Stats } from "./Stats.ts";
import { Transport } from "./Transport.ts";

const { Op, Status, toHex } = Protocol;
const EMPTY = new Uint8Array(0);

export const sha256 = (bytes: Uint8Array | string): Uint8Array => new Uint8Array(createHash("sha256").update(bytes).digest());

export interface BundleLimits {
  readonly maxBytes: number;
  readonly maxObjects: number;
}

export const defaultBundleLimits: BundleLimits = { maxBytes: 24 * 1024 * 1024, maxObjects: 4096 };

// Xcode's two stores over two tiers: the local directory first, then the remote cache. Writes
// always land locally; a writer session also uploads them in the background.
export class Cas extends Context.Service<
  Cas,
  {
    readonly put: (refs: ReadonlyArray<Uint8Array>, blob: Uint8Array) => Effect.Effect<Uint8Array>;
    readonly get: (id: Uint8Array) => Effect.Effect<Protocol.CasObject | undefined>;
    readonly getKv: (key: Uint8Array) => Effect.Effect<Protocol.KvValue | undefined>;
    readonly putKv: (key: Uint8Array, value: Protocol.KvValue) => Effect.Effect<void>;
    // Waits for the background uploads, at most `timeout`.
    readonly flush: (timeout: Duration.Input) => Effect.Effect<void>;
    readonly writer: Effect.Effect<boolean>;
  }
>()("warmbuild/Cas") {
  // `readOnly` keeps a session that may write from uploading: developers' Macs read what CI filled.
  static readonly layer = (bundleLimits: BundleLimits = defaultBundleLimits, options: { readonly readOnly?: boolean } = {}) =>
    Layer.effect(
      Cas,
      Effect.gen(function* () {
        const local = yield* LocalStore;
        const remote = yield* Remote;
        const stats = yield* Stats;
        const transport = yield* Transport;
        const writer = yield* Effect.cached(
          options.readOnly ? Effect.succeed(false) : transport.canWrite.pipe(Effect.orElseSucceed(() => false)),
        );

        const uploads = new Map<string, Deferred.Deferred<boolean>>();
        const background = new Set<Deferred.Deferred<boolean>>();
        const fetching = new Map<string, Promise<Protocol.CasObject | undefined>>();

        const inBackground = (work: Effect.Effect<boolean>) =>
          Effect.gen(function* () {
            const done = yield* Deferred.make<boolean>();
            background.add(done);
            yield* Effect.forkDetach(
              work.pipe(
                Effect.catchCause(() => Effect.succeed(false)),
                Effect.flatMap((ok) => Deferred.succeed(done, ok)),
                Effect.ensuring(Effect.sync(() => background.delete(done))),
              ),
            );
            return done;
          });

        const write = (op: Protocol.Op, key: Uint8Array, body: Uint8Array) =>
          remote.run({ op, key, body }).pipe(
            Effect.map((r) => {
              if (r.status === Status.Ok) {
                stats.add("remoteWrites");
                stats.add("bytesUp", body.length);
                return true;
              }
              stats.add("lostWrites");
              return false;
            }),
          );

        const read = (op: Protocol.Op, key: Uint8Array) =>
          remote.run({ op, key, body: EMPTY }).pipe(
            Effect.tap((r) =>
              Effect.sync(() => {
                stats.add("remoteReads");
                if (r.status === Status.Ok) stats.add("bytesDown", r.body.length);
              }),
            ),
          );

        const verified = (id: Uint8Array, bytes: Uint8Array) => {
          if (Protocol.equalBytes(sha256(bytes), id)) return true;
          stats.add("verifyFailures");
          return false;
        };

        const decodeObject = (bytes: Uint8Array) => {
          try {
            return Protocol.decodeObject(bytes);
          } catch {
            return undefined;
          }
        };

        const fetchObject = (id: Uint8Array, hex: string) =>
          Effect.gen(function* () {
            const r = yield* read(Op.GetObject, id);
            if (r.status !== Status.Ok || !verified(id, r.body)) return undefined;
            yield* local.putObject(hex, r.body);
            return decodeObject(r.body);
          });

        const get = (id: Uint8Array) =>
          Effect.gen(function* () {
            // The health check asks for the all-zero id; it is never stored.
            if (id.every((b) => b === 0)) return undefined;
            stats.add("casGets");
            const hex = toHex(id);
            const cached = yield* local.getObject(hex);
            if (cached) {
              stats.add("casLocalHits");
              return decodeObject(cached);
            }
            let inflight = fetching.get(hex);
            if (!inflight) {
              inflight = Effect.runPromise(fetchObject(id, hex)).finally(() => fetching.delete(hex));
              fetching.set(hex, inflight);
            }
            const found = yield* Effect.promise(() => inflight);
            stats.add(found ? "casRemoteHits" : "casMisses");
            return found;
          });

        const put = (refs: ReadonlyArray<Uint8Array>, blob: Uint8Array) =>
          Effect.gen(function* () {
            stats.add("casPuts");
            const bytes = Protocol.encodeObject({ refs, blob });
            const id = sha256(bytes);
            const hex = toHex(id);
            yield* local.putObject(hex, bytes);
            if ((yield* writer) && !uploads.has(hex)) {
              uploads.set(hex, yield* inBackground(write(Op.PutObject, id, bytes)));
            }
            return id;
          });

        const getKv = (key: Uint8Array) =>
          Effect.gen(function* () {
            stats.add("kvGets");
            const khex = toHex(sha256(key));
            const cached = yield* local.getKv(khex);
            if (cached) {
              stats.add("kvLocalHits");
              return Protocol.decodeKv(cached);
            }
            // One read answers with the bundle, or with the bare entry when there is none.
            const r = yield* read(Op.GetBundle, sha256(key));
            if (r.status !== Status.Ok) {
              stats.add("kvMisses");
              return undefined;
            }
            const decoded = yield* Effect.try(() => {
              const bundle = Protocol.decodeBundle(r.body);
              return { bundle, kv: Protocol.decodeKv(bundle.kv) };
            }).pipe(Effect.orElseSucceed(() => undefined));
            if (!decoded) {
              stats.add("kvMisses");
              return undefined;
            }
            for (const object of decoded.bundle.objects) {
              if (verified(object.id, object.bytes)) yield* local.putObject(toHex(object.id), object.bytes);
            }
            yield* local.putKv(khex, decoded.bundle.kv);
            stats.add(decoded.bundle.objects.length > 0 ? "kvBundleHits" : "kvRemoteHits");
            return decoded.kv;
          });

        // The objects an entry names, and what they reference, while they fit.
        const collect = (value: Protocol.KvValue) =>
          Effect.gen(function* () {
            const queue = [...value.values()].filter((v) => v.length === Protocol.KEY_BYTES);
            const seen = new Set<string>();
            const objects: Array<{ id: Uint8Array; bytes: Uint8Array }> = [];
            const named: Array<string> = [];
            let size = 0;
            while (queue.length > 0) {
              const id = queue.shift()!;
              const hex = toHex(id);
              if (seen.has(hex)) continue;
              seen.add(hex);
              const bytes = yield* local.getObject(hex);
              if (!bytes) continue;
              named.push(hex);
              if (objects.length >= bundleLimits.maxObjects || size + bytes.length > bundleLimits.maxBytes) continue;
              objects.push({ id, bytes });
              size += bytes.length;
              const object = decodeObject(bytes);
              if (object) queue.push(...object.refs.filter((r) => r.length === Protocol.KEY_BYTES));
            }
            return { objects, named };
          });

        const putKv = (key: Uint8Array, value: Protocol.KvValue) =>
          Effect.gen(function* () {
            stats.add("kvPuts");
            const kv = Protocol.encodeKv(value);
            const k = sha256(key);
            yield* local.putKv(toHex(k), kv);
            if (!(yield* writer)) return;
            yield* inBackground(
              Effect.gen(function* () {
                const { objects, named } = yield* collect(value);
                // An entry goes up only after every object it names, so a reader never finds an
                // entry whose objects are missing.
                for (const hex of named) {
                  const upload = uploads.get(hex);
                  if (upload && !(yield* Deferred.await(upload))) {
                    stats.add("lostWrites");
                    return false;
                  }
                }
                const [kvOk, bundleOk] = yield* Effect.all(
                  [write(Op.PutKv, k, kv), write(Op.PutBundle, k, Protocol.encodeBundle({ kv, objects }))],
                  { concurrency: 2 },
                );
                if (bundleOk) stats.add("bundlesWritten");
                return kvOk && bundleOk;
              }),
            );
          });

        const flush = (timeout: Duration.Input) =>
          Effect.gen(function* () {
            while (background.size > 0) {
              yield* Effect.forEach([...background], Deferred.await, { concurrency: "unbounded", discard: true });
            }
          }).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.void }));

        return { put, get, getKv, putKv, flush, writer };
      }),
    );
}
