import { Protocol } from "@warmbuild/api";
import { Deferred, Effect } from "effect";
import { unpack } from "@warmbuild/core/packing";
import { decodeObject, idsNamedBy, isObjectId, sha256 } from "./cas-keys.ts";
import type { LocalStore } from "./local-tier/local-store.ts";
import type { Remote } from "./remote.ts";
import type { Stats } from "./stats.ts";

const { Op, Status, toHex } = Protocol;
const EMPTY = new Uint8Array(0);

export interface CasTiers {
  readonly local: LocalStore["Service"];
  readonly remote: Remote["Service"];
  readonly stats: Stats["Service"];
}

type InflightFetch = Deferred.Deferred<Protocol.CasObject | undefined>;

export const makeFetches = ({ local, remote, stats }: CasTiers) => {
  const fetching = new Map<string, InflightFetch>();
  const fetchingInBulk = new Set<string>();

  const countRead = (result: Protocol.BatchResult) =>
    Effect.sync(() => {
      stats.add("remoteReads");
      if (result.status === Status.Ok) stats.add("bytesDown", result.body.length);
    });

  const read = (op: Protocol.Op, key: Uint8Array, bulk = false) =>
    remote.run({ op, key, body: EMPTY }, bulk).pipe(Effect.tap(countRead));

  const verified = (id: Uint8Array, bytes: Uint8Array) => {
    if (Protocol.equalBytes(sha256(bytes), id)) return true;
    stats.add("verifyFailures");
    return false;
  };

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
  const forget = (hex: string) =>
    Effect.sync(() => {
      fetching.delete(hex);
      fetchingInBulk.delete(hex);
    });

  const settle = Effect.fnUntraced(
    function* (id: Uint8Array, hex: string, bulk: boolean, done: InflightFetch) {
      const exit = yield* Effect.exit(fetchObject(id, hex, bulk));
      yield* Deferred.done(done, exit);
    },
    (settling, _id, hex) => Effect.ensuring(settling, forget(hex)),
  );

  const fetchShared = Effect.fnUntraced(function* (id: Uint8Array, hex: string, bulk = false) {
    const inflight = fetching.get(hex);
    // A compile that needs an object the preload has only queued reads it itself.
    if (inflight && !bulk && fetchingInBulk.has(hex)) {
      return yield* Effect.raceFirst(Deferred.await(inflight), fetchObject(id, hex, false));
    }
    if (inflight) return yield* Deferred.await(inflight);
    const done: InflightFetch = Deferred.makeUnsafe();
    fetching.set(hex, done);
    if (bulk) fetchingInBulk.add(hex);
    yield* Effect.forkDetach(settle(id, hex, bulk, done));
    return yield* Deferred.await(done);
  });

  const fetchTree = (id: Uint8Array, bulk: boolean): Effect.Effect<void> =>
    Effect.gen(function* () {
      const hex = toHex(id);
      const stored = yield* local.hasObject(hex);
      if (stored) return;
      const object = yield* fetchShared(id, hex, bulk);
      if (!object) return;
      const refs = object.refs.filter(isObjectId);
      yield* Effect.forEach(refs, (ref) => fetchTree(ref, bulk), {
        concurrency: "unbounded",
        discard: true,
      });
    });

  const prefetch = (value: Protocol.KvValue) =>
    Effect.forEach(idsNamedBy(value), (id) => fetchTree(id, false), {
      concurrency: "unbounded",
      discard: true,
    }).pipe(
      Effect.catchCause(() => Effect.void),
      Effect.forkDetach,
    );

  return { read, fetchShared, fetchTree, prefetch };
};
