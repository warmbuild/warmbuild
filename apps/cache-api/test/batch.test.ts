import { Limits, Protocol, type SessionClaims } from "@warmbuild/api";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { runBatch } from "../src/batch.ts";
import { ObjectStore, StoreError, type Scope } from "../src/object-store.ts";

const { Op, Status } = Protocol;
const EMPTY = new Uint8Array(0);

const writer: SessionClaims = {
  tenantId: "t1",
  tenant: "acme",
  subject: "repo:acme/app",
  repository: "acme/app",
  ref: "refs/heads/main",
  build: "acme/app/1/1",
  canWrite: true,
  expiresAt: Number.MAX_SAFE_INTEGER,
};
const scope: Scope = { tenantId: "t1", regions: ["enam"] };

const failingStore = Layer.succeed(ObjectStore, {
  get: () => Effect.fail(new StoreError({ cause: new Error("r2 down") })),
  putObject: () => Effect.fail(new StoreError({ cause: new Error("r2 down") })),
  put: () => Effect.fail(new StoreError({ cause: new Error("r2 down") })),
});

const storeOf = (bytes: Uint8Array) =>
  Layer.succeed(ObjectStore, {
    get: () => Effect.succeed({ found: Option.some({ bytes, source: "r2" as const }), reads: 1 }),
    putObject: () => Effect.succeed(true),
    put: () => Effect.void,
  });

describe("runBatch", () => {
  it.effect("answers Error for an operation whose store call fails, and runs the rest", () =>
    Effect.gen(function* () {
      const kv = Protocol.encodeKv(new Map());
      const outcome = yield* runBatch(
        writer,
        scope,
        [
          { op: Op.GetObject, key: new Uint8Array(32), body: EMPTY },
          { op: Op.PutKv, key: new Uint8Array(32), body: kv },
          { op: Op.PutKv, key: new Uint8Array(32), body: new Uint8Array([1]) },
        ],
        { storageFull: false },
      ).pipe(Effect.provide(failingStore));
      expect(outcome.results.map((result) => result.status)).toEqual([
        Status.Error,
        Status.Error,
        Status.Invalid,
      ]);
      expect([outcome.counters.objectGets, outcome.counters.invalid]).toEqual([1, 1]);
    }),
  );

  it.effect("defers reads once a response would pass its byte limit", () =>
    Effect.gen(function* () {
      const half = new Uint8Array(Limits.maxResponseBytes / 2 + 1);
      const get = { op: Op.GetObject, key: new Uint8Array(32), body: EMPTY };
      const outcome = yield* runBatch(writer, scope, [get, get], { storageFull: false }).pipe(
        Effect.provide(storeOf(half)),
      );
      expect(outcome.results.map((result) => result.status)).toEqual([Status.Ok, Status.Deferred]);
      expect(outcome.counters.bytesOut).toBe(half.length);
    }),
  );

  it.effect("denies writes when storage is full", () =>
    Effect.gen(function* () {
      const kv = Protocol.encodeKv(new Map());
      const outcome = yield* runBatch(
        writer,
        scope,
        [
          { op: Op.PutKv, key: new Uint8Array(32), body: kv },
          { op: Op.GetKv, key: new Uint8Array(32), body: EMPTY },
        ],
        { storageFull: true },
      ).pipe(Effect.provide(storeOf(kv)));
      expect(outcome.results.map((result) => result.status)).toEqual([Status.Denied, Status.Ok]);
      expect(outcome.counters.denied).toBe(1);
    }),
  );
});
