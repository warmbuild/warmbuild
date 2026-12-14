import { Protocol } from "@warmbuild/api";
import { Context, type Duration, Effect, Layer } from "effect";
import { makeFetches } from "./cas-fetches.ts";
import {
  decodeEntry,
  decodeObject,
  entryKey,
  idsNamedBy,
  isHealthCheck,
  sha256,
} from "./cas-keys.ts";
import { makeUploads } from "./cas-uploads.ts";
import { LocalStore } from "./local-tier/local-store.ts";
import { Remote } from "./remote.ts";
import { Stats } from "./stats.ts";
import { Transport } from "./transport/transport.ts";

const { Op, Status, toHex } = Protocol;

export interface CasOptions {
  readonly readOnly?: boolean;
}

export class Cas extends Context.Service<
  Cas,
  {
    readonly put: (refs: ReadonlyArray<Uint8Array>, blob: Uint8Array) => Effect.Effect<Uint8Array>;
    readonly get: (id: Uint8Array) => Effect.Effect<Protocol.CasObject | undefined>;
    readonly getKv: (key: Uint8Array) => Effect.Effect<Protocol.KvValue | undefined>;
    readonly putKv: (key: Uint8Array, value: Protocol.KvValue) => Effect.Effect<void>;
    readonly preload: (hashedKeys: ReadonlyArray<Uint8Array>) => Effect.Effect<void>;
    readonly usedKeys: () => ReadonlyArray<Uint8Array>;
    readonly readList: (key: Uint8Array) => Effect.Effect<Uint8Array | undefined>;
    readonly writeList: (key: Uint8Array, list: Uint8Array) => Effect.Effect<boolean>;
    readonly flush: (timeout: Duration.Input) => Effect.Effect<void>;
    readonly writer: Effect.Effect<boolean>;
  }
>()("warmbuild/Cas") {
  static readonly layer = (options: CasOptions = {}) => Layer.effect(Cas, makeCas(options));
}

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
    const { read, fetchShared, fetchTree, prefetch } = makeFetches({ local, remote, stats });
    const { write, startObjectUpload, startEntryUpload, flush } = makeUploads({
      local,
      remote,
      stats,
    });
    const used = new Set<string>();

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
        const canWrite = yield* writer;
        if (canWrite) yield* startObjectUpload(id, hex, bytes);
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
        const cached = yield* local.getKv(khex);
        if (cached) return;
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
      }).pipe(Effect.catchCause(() => Effect.void));

    const preloadAll = (hashedKeys: ReadonlyArray<Uint8Array>) =>
      Effect.forEach(hashedKeys, preloadEntry, { concurrency: "unbounded", discard: true }).pipe(
        Effect.catchCause(() => Effect.void),
      );

    const preload = Effect.fnUntraced(function* (hashedKeys: ReadonlyArray<Uint8Array>) {
      const started = Date.now();
      yield* Effect.ensuring(
        preloadAll(hashedKeys),
        Effect.sync(() => stats.add("preloadMs", Date.now() - started)),
      );
    });

    // On the bulk lane: an API that does not know lists yet refuses the whole request a list
    // read is in.
    const readList = (key: Uint8Array) =>
      read(Op.GetList, key, true).pipe(
        Effect.map((result) => (result.status === Status.Ok ? result.body : undefined)),
      );

    const writeList = (key: Uint8Array, list: Uint8Array) =>
      Effect.gen(function* () {
        const canWrite = yield* writer;
        if (!canWrite) return false;
        return yield* write(Op.PutList, key, list);
      });

    const putKv = (key: Uint8Array, value: Protocol.KvValue) =>
      Effect.gen(function* () {
        stats.add("kvPuts");
        const kv = Protocol.encodeKv(value);
        const hashedKey = entryKey(key);
        used.add(toHex(hashedKey));
        yield* local.putKv(toHex(hashedKey), kv);
        const canWrite = yield* writer;
        if (!canWrite) return;
        yield* startEntryUpload(hashedKey, kv, value);
      });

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
