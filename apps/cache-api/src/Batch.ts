import { Limits, Protocol, type SessionClaims } from "@warmbuild/api";
import { Effect, Option } from "effect";
import { type Kind, ObjectStore, type Scope } from "./ObjectStore.ts";
import type { Counter } from "./Usage.ts";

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
]);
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
          "ops", "objectGets", "objectHits", "objectPuts", "kvGets", "kvHits", "kvPuts", "bundleGets", "bundleHits",
          "bundlePuts", "r2Reads", "r2Writes", "edgeHits", "bytesIn", "bytesOut", "hits", "misses", "durationMs",
          "denied", "invalid",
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
        if (responseBytes > 0 && responseBytes + found.value.bytes.length > Limits.maxResponseBytes) {
          return Protocol.result(Status.Deferred);
        }
        responseBytes += found.value.bytes.length;
        counters.bytesOut += found.value.bytes.length;
        if (kind === "o" || kind === "z") counters.objectHits++;
        else if (kind === "k") counters.kvHits++;
        else counters.bundleHits++;
        return Protocol.result(Status.Ok, found.value.bytes);
      });

    const one = ({ op, key, body }: Protocol.BatchOp) =>
      Effect.gen(function* () {
        if (isWrite(op)) {
          if (!session.canWrite || options.storageFull) {
            counters.denied++;
            return Protocol.result(Status.Denied);
          }
          counters.bytesIn += body.length;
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
            if (!Protocol.isPacked(body)) {
              counters.invalid++;
              return Protocol.result(Status.Invalid);
            }
            counters.r2Reads++;
            if (yield* store.putObject(scope, "z", Protocol.toHex(key), body)) counters.r2Writes++;
            return Protocol.result(Status.Ok);
          }
          case Op.GetKv:
            counters.kvGets++;
            return yield* read("k", key);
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
            if (yield* store.putObject(scope, "o", Protocol.toHex(key), body)) counters.r2Writes++;
            return Protocol.result(Status.Ok);
          }
          case Op.PutKv:
          case Op.PutBundle: {
            const kind = op === Op.PutKv ? "k" : "b";
            const valid = yield* Effect.try(() => (kind === "k" ? Protocol.decodeKv(body) : Protocol.decodeBundle(body))).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
            if (!valid) {
              counters.invalid++;
              return Protocol.result(Status.Invalid);
            }
            if (kind === "k") counters.kvPuts++;
            else counters.bundlePuts++;
            counters.r2Writes++;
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
