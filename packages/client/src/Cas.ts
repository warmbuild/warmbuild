import { createHash } from "node:crypto";
import { Protocol } from "@warmbuild/api";
import { Context, Deferred, type Duration, Effect, Layer } from "effect";
import { LocalStore } from "./LocalStore.ts";
import { Remote } from "./Remote.ts";
import { Stats } from "./Stats.ts";
import { Transport } from "./Transport.ts";

const { Op, Status, toHex } = Protocol;
const EMPTY = new Uint8Array(0);

export const sha256 = (bytes: Uint8Array | string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

export interface BundleLimits {
  readonly maxBytes: number;
  readonly maxObjects: number;
}

// A bundle answers a key lookup with the objects it names in one read; these keep one response
// within what the Worker sends at once.
export const defaultBundleLimits: BundleLimits = { maxBytes: 24 * 1024 * 1024, maxObjects: 4096 };

export interface CasOptions {
  // Keeps a session that may write from uploading: developers' Macs read what CI filled.
  readonly readOnly?: boolean;
}

interface StoredObject {
  readonly id: Uint8Array;
  readonly bytes: Uint8Array;
}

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
  static readonly layer = (
    bundleLimits: BundleLimits = defaultBundleLimits,
    options: CasOptions = {},
  ) => Layer.effect(Cas, makeCas(bundleLimits, options));
}

const decodeObject = (bytes: Uint8Array) => {
  try {
    return Protocol.decodeObject(bytes);
  } catch {
    return undefined;
  }
};

const decodeBundle = (bytes: Uint8Array) => {
  try {
    const bundle = Protocol.decodeBundle(bytes);
    return { bundle, kv: Protocol.decodeKv(bundle.kv) };
  } catch {
    return undefined;
  }
};

// The health check asks for the all-zero id; it is never stored.
const isHealthCheck = (id: Uint8Array) => id.every((byte) => byte === 0);

const isObjectId = (bytes: Uint8Array) => bytes.length === Protocol.KEY_BYTES;

// Every function below runs once or more per compile request: no spans.
const makeCas = (bundleLimits: BundleLimits, options: CasOptions) =>
  Effect.gen(function* () {
    const local = yield* LocalStore;
    const remote = yield* Remote;
    const stats = yield* Stats;
    const transport = yield* Transport;
    const writer = yield* Effect.cached(
      options.readOnly
        ? Effect.succeed(false)
        : transport.canWrite.pipe(Effect.orElseSucceed(() => false)),
    );

    // Object uploads by hex id, so an entry can wait for the objects it names.
    const uploads = new Map<string, Deferred.Deferred<boolean>>();
    // Everything still uploading, for `flush`.
    const background = new Set<Deferred.Deferred<boolean>>();
    // Remote object reads in flight by hex id: concurrent requests for one object share a read.
    const fetching = new Map<string, Deferred.Deferred<Protocol.CasObject | undefined>>();

    // Runs `work` detached from the request that started it; the result says whether it uploaded.
    const inBackground = (work: Effect.Effect<boolean>) =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<boolean>();
        background.add(done);
        const settle = work.pipe(
          Effect.catchCause(() => Effect.succeed(false)),
          Effect.flatMap((ok) => Deferred.succeed(done, ok)),
          Effect.ensuring(Effect.sync(() => background.delete(done))),
        );
        yield* Effect.forkDetach(settle);
        return done;
      });

    const countWrite = (status: Protocol.Status, size: number) =>
      Effect.sync(() => {
        if (status !== Status.Ok) {
          stats.add("lostWrites");
          return false;
        }
        stats.add("remoteWrites");
        stats.add("bytesUp", size);
        return true;
      });

    const write = (op: Protocol.Op, key: Uint8Array, body: Uint8Array) =>
      remote.run({ op, key, body }).pipe(Effect.flatMap((r) => countWrite(r.status, body.length)));

    const countRead = (result: Protocol.BatchResult) =>
      Effect.sync(() => {
        stats.add("remoteReads");
        if (result.status === Status.Ok) stats.add("bytesDown", result.body.length);
      });

    const read = (op: Protocol.Op, key: Uint8Array) =>
      remote.run({ op, key, body: EMPTY }).pipe(Effect.tap(countRead));

    const verified = (id: Uint8Array, bytes: Uint8Array) => {
      if (Protocol.equalBytes(sha256(bytes), id)) return true;
      stats.add("verifyFailures");
      return false;
    };

    const fetchObject = (id: Uint8Array, hex: string) =>
      Effect.gen(function* () {
        const result = yield* read(Op.GetObject, id);
        if (result.status !== Status.Ok || !verified(id, result.body)) return undefined;
        yield* local.putObject(hex, result.body);
        return decodeObject(result.body);
      });

    // The read runs detached, so a request that gives up does not fail the others waiting on it.
    const fetchShared = (id: Uint8Array, hex: string) =>
      Effect.suspend(() => {
        const inflight = fetching.get(hex);
        if (inflight) return Deferred.await(inflight);
        const done = Deferred.makeUnsafe<Protocol.CasObject | undefined>();
        fetching.set(hex, done);
        const settle = fetchObject(id, hex).pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.ensuring(Effect.sync(() => fetching.delete(hex))),
        );
        return Effect.forkDetach(settle).pipe(Effect.andThen(Deferred.await(done)));
      });

    const get = (id: Uint8Array) =>
      Effect.gen(function* () {
        if (isHealthCheck(id)) return undefined;
        stats.add("casGets");
        const hex = toHex(id);
        const cached = yield* local.getObject(hex);
        if (cached) {
          stats.add("casLocalHits");
          return decodeObject(cached);
        }
        const found = yield* fetchShared(id, hex);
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

    // Keeps a bundle's objects (those that hash right) and its entry in the local tier.
    const storeBundle = (khex: string, bundle: Protocol.Bundle) =>
      Effect.gen(function* () {
        for (const object of bundle.objects) {
          if (verified(object.id, object.bytes)) {
            yield* local.putObject(toHex(object.id), object.bytes);
          }
        }
        yield* local.putKv(khex, bundle.kv);
      });

    const getKv = (key: Uint8Array) =>
      Effect.gen(function* () {
        stats.add("kvGets");
        const hashedKey = sha256(key);
        const khex = toHex(hashedKey);
        const cached = yield* local.getKv(khex);
        if (cached) {
          stats.add("kvLocalHits");
          return Protocol.decodeKv(cached);
        }
        // One read answers with the bundle, or with the bare entry when there is none.
        const result = yield* read(Op.GetBundle, hashedKey);
        const decoded = result.status === Status.Ok ? decodeBundle(result.body) : undefined;
        if (!decoded) {
          stats.add("kvMisses");
          return undefined;
        }
        yield* storeBundle(khex, decoded.bundle);
        stats.add(decoded.bundle.objects.length > 0 ? "kvBundleHits" : "kvRemoteHits");
        return decoded.kv;
      });

    const fitsInBundle = (objects: ReadonlyArray<StoredObject>, size: number, next: number) =>
      objects.length < bundleLimits.maxObjects && size + next <= bundleLimits.maxBytes;

    // The objects an entry names, and what they reference, while they fit; `named` lists every
    // object found locally, bundled or not, so the entry waits for all of their uploads.
    const collect = (value: Protocol.KvValue) =>
      Effect.gen(function* () {
        const queue = [...value.values()].filter(isObjectId);
        const seen = new Set<string>();
        const objects: Array<StoredObject> = [];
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
          if (!fitsInBundle(objects, size, bytes.length)) continue;
          objects.push({ id, bytes });
          size += bytes.length;
          const object = decodeObject(bytes);
          if (object) queue.push(...object.refs.filter(isObjectId));
        }
        return { objects, named };
      });

    // False when an object upload the entry needs was lost.
    const objectsUploaded = (named: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        for (const hex of named) {
          const upload = uploads.get(hex);
          if (upload && !(yield* Deferred.await(upload))) return false;
        }
        return true;
      });

    // An entry goes up only after every object it names, so a reader never finds an entry whose
    // objects are missing.
    const uploadEntry = (hashedKey: Uint8Array, kv: Uint8Array, value: Protocol.KvValue) =>
      Effect.gen(function* () {
        const { objects, named } = yield* collect(value);
        if (!(yield* objectsUploaded(named))) {
          stats.add("lostWrites");
          return false;
        }
        const bundle = Protocol.encodeBundle({ kv, objects });
        const [kvOk, bundleOk] = yield* Effect.all(
          [write(Op.PutKv, hashedKey, kv), write(Op.PutBundle, hashedKey, bundle)],
          { concurrency: 2 },
        );
        if (bundleOk) stats.add("bundlesWritten");
        return kvOk && bundleOk;
      });

    const putKv = (key: Uint8Array, value: Protocol.KvValue) =>
      Effect.gen(function* () {
        stats.add("kvPuts");
        const kv = Protocol.encodeKv(value);
        const hashedKey = sha256(key);
        yield* local.putKv(toHex(hashedKey), kv);
        if (!(yield* writer)) return;
        yield* inBackground(uploadEntry(hashedKey, kv, value));
      });

    // Uploads started while flushing (an entry waiting on objects) are waited for too.
    const flush = (timeout: Duration.Input) =>
      Effect.gen(function* () {
        while (background.size > 0) {
          yield* Effect.forEach([...background], Deferred.await, {
            concurrency: "unbounded",
            discard: true,
          });
        }
      }).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.void }));

    return { put, get, getKv, putKv, flush, writer };
  });
