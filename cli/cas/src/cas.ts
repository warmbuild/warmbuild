import { createHash } from "node:crypto";
import { Protocol } from "@warmbuild/api";
import { Context, Deferred, type Duration, Effect, Layer } from "effect";
import { LocalStore } from "./local-store.ts";
import { pack, unpack } from "@warmbuild/core/packing";
import { Remote } from "./remote.ts";
import { Stats } from "./stats.ts";
import { Transport } from "./transport.ts";

const { Op, Status, toHex } = Protocol;
const EMPTY = new Uint8Array(0);

export const sha256 = (bytes: Uint8Array | string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

// Entries are stored under the hash of this and Xcode's key. A client that packs its objects
// must not share entries with one that does not: neither finds the objects the other's name.
const ENTRY_GENERATION = "warmbuild entries 2\n";

export const entryKey = (key: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(ENTRY_GENERATION).update(key).digest());

export interface CasOptions {
  // Keeps a session that may write from uploading: developers' Macs read what CI filled.
  readonly readOnly?: boolean;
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
    // Brings the entries under these hashed keys, and every object they name, into the local
    // tier, without anything waiting for them.
    readonly preload: (hashedKeys: ReadonlyArray<Uint8Array>) => Effect.Effect<void>;
    // The hashed keys of the entries this build found or wrote.
    readonly usedKeys: () => ReadonlyArray<Uint8Array>;
    // One of the lists the remote tier keeps for this session's repository, and no other's: the
    // preload's own. A session without a repository (a developer's token) has none.
    readonly readList: (key: Uint8Array) => Effect.Effect<Uint8Array | undefined>;
    // False when the session may not write or the write was lost.
    readonly writeList: (key: Uint8Array, list: Uint8Array) => Effect.Effect<boolean>;
    // Waits for the background uploads, at most `timeout`.
    readonly flush: (timeout: Duration.Input) => Effect.Effect<void>;
    readonly writer: Effect.Effect<boolean>;
  }
>()("warmbuild/Cas") {
  static readonly layer = (options: CasOptions = {}) => Layer.effect(Cas, makeCas(options));
}

const decodeObject = (bytes: Uint8Array) => {
  try {
    return Protocol.decodeObject(bytes);
  } catch {
    return undefined;
  }
};

const decodeEntry = (kv: Uint8Array) => {
  try {
    return Protocol.decodeKv(kv);
  } catch {
    return undefined;
  }
};

// The health check asks for the all-zero id; it is never stored.
const isHealthCheck = (id: Uint8Array) => id.every((byte) => byte === 0);

const isObjectId = (bytes: Uint8Array) => bytes.length === Protocol.KEY_BYTES;

// How a 32-byte bytes field with number 2 starts in a protobuf message: its tag, then its length.
const ID_FIELD_TAG = 0x12;
const ID_FIELD_BYTES = 2 + Protocol.KEY_BYTES;
// A compile leaves a handful of outputs. A value that reads as naming more is not Xcode's, and
// must not make a build fetch whatever its writer chose.
const MAX_IDS_PER_VALUE = 256;

// The objects an entry's value may name. Xcode stores one protobuf message per action that names
// each output twice: by the digest of Xcode's own store (65 bytes) and by the id this server gave
// the object (field 2, 32 bytes). Its schema is not public, so every place that reads as such a
// field is a candidate; callers drop the ones that name no stored object. A value that is an id
// and nothing else names that object.
export const namedObjectIds = (value: Uint8Array): ReadonlyArray<Uint8Array> => {
  if (isObjectId(value)) return [value];
  const ids: Array<Uint8Array> = [];
  for (let at = 0; at + ID_FIELD_BYTES <= value.length; at++) {
    if (ids.length === MAX_IDS_PER_VALUE) break;
    if (value[at] === ID_FIELD_TAG && value[at + 1] === Protocol.KEY_BYTES) {
      ids.push(value.subarray(at + 2, at + ID_FIELD_BYTES));
    }
  }
  return ids;
};

const idsNamedBy = (value: Protocol.KvValue) => [...value.values()].flatMap(namedObjectIds);

// Every function below runs once or more per compile request: no spans.
const makeCas = (options: CasOptions) =>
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
    // The entries this build found or wrote, by the hex of their hashed keys.
    const used = new Set<string>();
    // Everything still uploading, for `flush`.
    const background = new Set<Deferred.Deferred<boolean>>();
    // Remote object reads in flight by hex id: concurrent requests for one object share a read.
    const fetching = new Map<string, Deferred.Deferred<Protocol.CasObject | undefined>>();
    // Those of them nothing waited for when they started: they queue behind the whole preload.
    const fetchingInBulk = new Set<string>();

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
          if (status === Status.Denied) stats.add("deniedWrites");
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

    const read = (op: Protocol.Op, key: Uint8Array, bulk = false) =>
      remote.run({ op, key, body: EMPTY }, bulk).pipe(Effect.tap(countRead));

    // The API cannot check a packed object against its id, so every one read is checked here.
    const verified = (id: Uint8Array, bytes: Uint8Array) => {
      if (Protocol.equalBytes(sha256(bytes), id)) return true;
      stats.add("verifyFailures");
      return false;
    };

    const uploadObject = (id: Uint8Array, bytes: Uint8Array) =>
      pack(bytes).pipe(Effect.flatMap((packed) => write(Op.PutPacked, id, packed)));

    const fetchObject = (id: Uint8Array, hex: string, bulk: boolean) =>
      Effect.gen(function* () {
        const result = yield* read(Op.GetPacked, id, bulk);
        if (result.status !== Status.Ok) return undefined;
        const bytes = yield* unpack(result.body);
        if (!bytes) stats.add("verifyFailures");
        if (!bytes || !verified(id, bytes)) return undefined;
        yield* local.putObject(hex, bytes);
        return decodeObject(bytes);
      });

    // The read runs detached, so a request that gives up does not fail the others waiting on it.
    const fetchShared = (id: Uint8Array, hex: string, bulk = false) =>
      Effect.suspend(() => {
        const inflight = fetching.get(hex);
        // A compile that needs an object the preload has only queued reads it itself.
        if (inflight && !bulk && fetchingInBulk.has(hex)) {
          return Effect.raceFirst(Deferred.await(inflight), fetchObject(id, hex, false));
        }
        if (inflight) return Deferred.await(inflight);
        const done = Deferred.makeUnsafe<Protocol.CasObject | undefined>();
        fetching.set(hex, done);
        if (bulk) fetchingInBulk.add(hex);
        const forget = Effect.sync(() => {
          fetching.delete(hex);
          fetchingInBulk.delete(hex);
        });
        const settle = fetchObject(id, hex, bulk).pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.ensuring(forget),
        );
        return Effect.forkDetach(settle).pipe(Effect.andThen(Deferred.await(done)));
      });

    // Fetches an object and everything it references that is not in the local tier.
    const fetchTree = (id: Uint8Array, bulk: boolean): Effect.Effect<void> =>
      Effect.gen(function* () {
        const hex = toHex(id);
        if (yield* local.hasObject(hex)) return;
        const object = yield* fetchShared(id, hex, bulk);
        if (!object) return;
        const refs = object.refs.filter(isObjectId);
        yield* Effect.forEach(refs, (ref) => fetchTree(ref, bulk), {
          concurrency: "unbounded",
          discard: true,
        });
      });

    // Xcode asks for an entry's objects one after another, each a round trip; fetching them as
    // soon as the entry is known puts them in the local tier, or on their way, before it asks.
    // It asks at once, so these reads go with the compiles' own, not with the preload's.
    const prefetch = (value: Protocol.KvValue) =>
      Effect.forEach(idsNamedBy(value), (id) => fetchTree(id, false), {
        concurrency: "unbounded",
        discard: true,
      }).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.forkDetach,
      );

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
          uploads.set(hex, yield* inBackground(uploadObject(id, bytes)));
        }
        return id;
      });

    const getKv = (key: Uint8Array) =>
      Effect.gen(function* () {
        stats.add("kvGets");
        const hashedKey = entryKey(key);
        const khex = toHex(hashedKey);
        const cached = yield* local.getKv(khex);
        if (cached) {
          stats.add("kvLocalHits");
          used.add(khex);
          return Protocol.decodeKv(cached);
        }
        const result = yield* read(Op.GetKv, hashedKey);
        const value = result.status === Status.Ok ? decodeEntry(result.body) : undefined;
        if (!value) {
          stats.add("kvMisses");
          return undefined;
        }
        yield* local.putKv(khex, result.body);
        stats.add("kvRemoteHits");
        used.add(khex);
        yield* prefetch(value);
        return value;
      });

    const preloadEntry = (hashedKey: Uint8Array) =>
      Effect.gen(function* () {
        const khex = toHex(hashedKey);
        if (yield* local.getKv(khex)) return;
        const result = yield* read(Op.GetKv, hashedKey, true);
        const value = result.status === Status.Ok ? decodeEntry(result.body) : undefined;
        if (!value) return;
        yield* Effect.forEach(idsNamedBy(value), (id) => fetchTree(id, true), {
          concurrency: "unbounded",
          discard: true,
        });
        // The entry last: a lookup that finds it finds its objects too.
        yield* local.putKv(khex, result.body);
        stats.add("preloadedEntries");
        // One entry that cannot be fetched or stored must not stop the others.
      }).pipe(Effect.catchCause(() => Effect.void));

    const preload = (hashedKeys: ReadonlyArray<Uint8Array>) =>
      Effect.suspend(() => {
        const started = Date.now();
        return Effect.forEach(hashedKeys, preloadEntry, {
          concurrency: "unbounded",
          discard: true,
        }).pipe(
          Effect.catchCause(() => Effect.void),
          Effect.ensuring(Effect.sync(() => stats.add("preloadMs", Date.now() - started))),
        );
      });

    // On the bulk lane, apart from the compile's reads: an API that does not know lists yet
    // refuses the whole request a list read is in.
    const readList = (key: Uint8Array) =>
      read(Op.GetList, key, true).pipe(
        Effect.map((result) => (result.status === Status.Ok ? result.body : undefined)),
      );

    const writeList = (key: Uint8Array, list: Uint8Array) =>
      Effect.gen(function* () {
        if (!(yield* writer)) return false;
        return yield* write(Op.PutList, key, list);
      });

    // Every object an entry names, and what those reference, that is in the local tier: the
    // objects this build may be uploading.
    const namedLocally = (value: Protocol.KvValue) =>
      Effect.gen(function* () {
        const queue = idsNamedBy(value);
        const named = new Set<string>();
        while (queue.length > 0) {
          const hex = toHex(queue.shift()!);
          if (named.has(hex)) continue;
          const bytes = yield* local.getObject(hex);
          if (!bytes) continue;
          named.add(hex);
          queue.push(...(decodeObject(bytes)?.refs.filter(isObjectId) ?? []));
        }
        return [...named];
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
        const named = yield* namedLocally(value);
        if (!(yield* objectsUploaded(named))) {
          stats.add("lostWrites");
          return false;
        }
        return yield* write(Op.PutKv, hashedKey, kv);
      });

    const putKv = (key: Uint8Array, value: Protocol.KvValue) =>
      Effect.gen(function* () {
        stats.add("kvPuts");
        const kv = Protocol.encodeKv(value);
        const hashedKey = entryKey(key);
        used.add(toHex(hashedKey));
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

    const usedKeys = () => [...used].map(Protocol.fromHex);

    return {
      put,
      get,
      getKv,
      putKv,
      preload,
      usedKeys,
      readList,
      writeList,
      flush,
      writer,
    };
  });
