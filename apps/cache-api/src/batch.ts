import { Limits, Protocol, type SessionClaims } from "@warmbuild/api";
import { Effect, Option } from "effect";
import { type Kind, ObjectStore, type Scope } from "./object-store.ts";
import type { Counter } from "./usage.ts";

const { Op, Status } = Protocol;

const sha256 = (bytes: Uint8Array) =>
  Effect.promise(async () => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));

export interface BatchOutcome {
  readonly results: ReadonlyArray<Protocol.BatchResult>;
  readonly counters: Record<Counter, number>;
}

const WRITES: ReadonlySet<Protocol.Op> = new Set([
  Op.PutObject,
  Op.PutKv,
  Op.PutBundle,
  Op.PutPacked,
  Op.PutList,
]);
const LISTS: ReadonlySet<Protocol.Op> = new Set([Op.GetList, Op.PutList]);

// Where a repository's list lives: under the session's repository and the client's key. The
// repository comes from the signed session, so no session can name another repository's list,
// and a list is a kind of its own, out of reach of GetKv.
const LIST_VERSION = "warmbuild list 1";
const listHex = (repository: string, key: Uint8Array) =>
  Effect.map(
    sha256(new TextEncoder().encode(`${LIST_VERSION}\0${repository}\0${Protocol.toHex(key)}`)),
    Protocol.toHex,
  );

// A plain packed object can be checked against its id here; a compressed one only by its reader.
const plainMatchesId = (key: Uint8Array, body: Uint8Array) =>
  Effect.gen(function* () {
    if (body[0] !== Protocol.Packing.Plain) return true;
    return Protocol.equalBytes(yield* sha256(body.subarray(1)), key);
  });
const isWrite = (op: Protocol.Op) => WRITES.has(op);

export const runBatch = (
  session: SessionClaims,
  scope: Scope,
  ops: ReadonlyArray<Protocol.BatchOp>,
  options: { readonly storageFull: boolean },
) =>
  Effect.gen(function* () {
    const store = yield* ObjectStore;
    const counters = Object.fromEntries(
      (
        [
          "ops",
          "objectGets",
          "objectHits",
          "objectPuts",
          "kvGets",
          "kvHits",
          "kvPuts",
          "bundleGets",
          "bundleHits",
          "bundlePuts",
          "r2Reads",
          "r2Writes",
          "edgeHits",
          "bytesIn",
          "bytesOut",
          "hits",
          "misses",
          "durationMs",
          "denied",
          "invalid",
        ] as const
      ).map((c) => [c, 0]),
    ) as Record<Counter, number>;
    counters.ops = ops.length;
    let responseBytes = 0;

    const read = (kind: Kind, key: Uint8Array) =>
      Effect.gen(function* () {
        if (responseBytes >= Limits.maxResponseBytes) return Protocol.result(Status.Deferred);
        const { found, reads } = yield* store.get(scope, kind, Protocol.toHex(key));
        counters.r2Reads += reads;
        if (Option.isNone(found)) return Protocol.result(Status.NotFound);
        if (found.value.source === "edge") counters.edgeHits++;
        if (
          responseBytes > 0 &&
          responseBytes + found.value.bytes.length > Limits.maxResponseBytes
        ) {
          return Protocol.result(Status.Deferred);
        }
        responseBytes += found.value.bytes.length;
        counters.bytesOut += found.value.bytes.length;
        if (kind === "o" || kind === "z") counters.objectHits++;
        else if (kind === "k" || kind === "l") counters.kvHits++;
        else counters.bundleHits++;
        return Protocol.result(Status.Ok, found.value.bytes);
      });

    // The stored key of the session's repository's list, as bytes like every other key.
    const listKey = (key: Uint8Array) =>
      Effect.map(listHex(session.repository, key), Protocol.fromHex);

    // A write that reached R2, as opposed to an object the store had already. A batch's bytesIn
    // counts only these: it is what the storage quota sums (a build row's bytesIn is the
    // client's upload, which the dashboard shows).
    const stored = (body: Uint8Array) => {
      counters.r2Writes++;
      counters.bytesIn += body.length;
    };

    const one = ({ op, key, body }: Protocol.BatchOp) =>
      Effect.gen(function* () {
        // Lists belong to a repository: a developer's token, which names none, has no lists.
        if (LISTS.has(op) && !session.repository) {
          counters.denied++;
          return Protocol.result(Status.Denied);
        }
        if (isWrite(op)) {
          if (!session.canWrite || options.storageFull) {
            counters.denied++;
            return Protocol.result(Status.Denied);
          }
        }
        switch (op) {
          case Op.GetObject:
            counters.objectGets++;
            return yield* read("o", key);
          case Op.GetPacked:
            counters.objectGets++;
            return yield* read("z", key);
          case Op.PutPacked: {
            counters.objectPuts++;
            if (!Protocol.isPacked(body) || !(yield* plainMatchesId(key, body))) {
              counters.invalid++;
              return Protocol.result(Status.Invalid);
            }
            counters.r2Reads++;
            if (yield* store.putObject(scope, "z", Protocol.toHex(key), body)) stored(body);
            return Protocol.result(Status.Ok);
          }
          case Op.GetKv:
            counters.kvGets++;
            return yield* read("k", key);
          case Op.GetList:
            counters.kvGets++;
            return yield* read("l", yield* listKey(key));
          case Op.PutList: {
            const valid = yield* Effect.try(() => Protocol.decodeKv(body)).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
            if (!valid) {
              counters.invalid++;
              return Protocol.result(Status.Invalid);
            }
            counters.kvPuts++;
            stored(body);
            yield* store.put(scope, "l", Protocol.toHex(yield* listKey(key)), body);
            return Protocol.result(Status.Ok);
          }
          case Op.GetBundle: {
            // Without a bundle the bare entry answers, wrapped as a bundle with no objects.
            counters.bundleGets++;
            const bundle = yield* read("b", key);
            if (bundle.status !== Status.NotFound) return bundle;
            const kv = yield* read("k", key);
            if (kv.status !== Status.Ok) return kv;
            return Protocol.result(Status.Ok, Protocol.encodeBundle({ kv: kv.body, objects: [] }));
          }
          case Op.PutObject: {
            counters.objectPuts++;
            if (!Protocol.equalBytes(yield* sha256(body), key)) {
              counters.invalid++;
              return Protocol.result(Status.Invalid);
            }
            counters.r2Reads++;
            if (yield* store.putObject(scope, "o", Protocol.toHex(key), body)) stored(body);
            return Protocol.result(Status.Ok);
          }
          case Op.PutKv:
          case Op.PutBundle: {
            const kind = op === Op.PutKv ? "k" : "b";
            const valid = yield* Effect.try(() =>
              kind === "k" ? Protocol.decodeKv(body) : Protocol.decodeBundle(body),
            ).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
            if (!valid) {
              counters.invalid++;
              return Protocol.result(Status.Invalid);
            }
            if (kind === "k") counters.kvPuts++;
            else counters.bundlePuts++;
            stored(body);
            yield* store.put(scope, kind, Protocol.toHex(key), body);
            return Protocol.result(Status.Ok);
          }
        }
      }).pipe(
        Effect.catchTag("StoreError", (e) =>
          Effect.logWarning("store error", e.cause).pipe(Effect.as(Protocol.result(Status.Error))),
        ),
      );

    const results = yield* Effect.forEach(ops, one, { concurrency: 16 });
    return { results, counters } satisfies BatchOutcome;
  });
