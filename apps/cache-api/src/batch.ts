import { Limits, Protocol, type SessionClaims } from "@warmbuild/api";
import { type Context, Effect, Option } from "effect";
import { type Kind, ObjectStore, type Scope } from "./object-store.ts";
import type { Counter } from "./usage.ts";

const { Op, Status } = Protocol;

// How many of a batch's operations run at once, and so how many R2 and edge-cache requests one
// batch keeps in flight.
const BATCH_OP_CONCURRENCY = 16;

const sha256 = (bytes: Uint8Array) =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)),
    (digest) => new Uint8Array(digest),
  );

export interface BatchOutcome {
  readonly results: ReadonlyArray<Protocol.BatchResult>;
  readonly counters: Record<Counter, number>;
}

interface BatchState {
  readonly session: SessionClaims;
  readonly scope: Scope;
  readonly store: Context.Service.Shape<typeof ObjectStore>;
  readonly storageFull: boolean;
  readonly counters: Record<Counter, number>;
  readonly response: { bytes: number };
}

const WRITES: ReadonlySet<Protocol.Op> = new Set([
  Op.PutObject,
  Op.PutKv,
  Op.PutBundle,
  Op.PutPacked,
  Op.PutList,
]);
const LISTS: ReadonlySet<Protocol.Op> = new Set([Op.GetList, Op.PutList]);

// The repository comes from the signed session, so no session can name another repository's
// list, and a list is a kind of its own, out of reach of GetKv.
const LIST_VERSION = "warmbuild list 1";
const listHex = (repository: string, key: Uint8Array) =>
  Effect.map(
    sha256(new TextEncoder().encode(`${LIST_VERSION}\0${repository}\0${Protocol.toHex(key)}`)),
    Protocol.toHex,
  );

const listKey = (session: SessionClaims, key: Uint8Array) =>
  Effect.map(listHex(session.repository, key), Protocol.fromHex);

const plainMatchesId = (key: Uint8Array, body: Uint8Array) =>
  Effect.gen(function* () {
    if (body[0] !== Protocol.Packing.Plain) return true;
    return Protocol.equalBytes(yield* sha256(body.subarray(1)), key);
  });

const decodes = (decode: (body: Uint8Array) => unknown, body: Uint8Array) =>
  Effect.try(() => decode(body)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const isDenied = (state: BatchState, op: Protocol.Op) => {
  if (LISTS.has(op) && !state.session.repository) return true;
  return WRITES.has(op) && (!state.session.canWrite || state.storageFull);
};

const emptyCounters = (): Record<Counter, number> => ({
  ops: 0,
  objectGets: 0,
  objectHits: 0,
  objectPuts: 0,
  kvGets: 0,
  kvHits: 0,
  kvPuts: 0,
  bundleGets: 0,
  bundleHits: 0,
  bundlePuts: 0,
  r2Reads: 0,
  r2Writes: 0,
  edgeHits: 0,
  bytesIn: 0,
  bytesOut: 0,
  hits: 0,
  misses: 0,
  durationMs: 0,
  denied: 0,
  invalid: 0,
});

const countHit = (counters: Record<Counter, number>, kind: Kind) => {
  if (kind === "o" || kind === "z") counters.objectHits++;
  else if (kind === "k" || kind === "l") counters.kvHits++;
  else counters.bundleHits++;
};

// Only writes that reached R2 count toward a batch's bytesIn: the storage quota sums it.
const stored = (counters: Record<Counter, number>, body: Uint8Array) => {
  counters.r2Writes++;
  counters.bytesIn += body.length;
};

const invalid = (counters: Record<Counter, number>) => {
  counters.invalid++;
  return Protocol.result(Status.Invalid);
};

const overflowsResponse = (state: BatchState, bytes: Uint8Array) =>
  state.response.bytes > 0 && state.response.bytes + bytes.length > Limits.maxResponseBytes;

const read = (state: BatchState, kind: Kind, key: Uint8Array) =>
  Effect.gen(function* () {
    const { counters, response } = state;
    if (response.bytes >= Limits.maxResponseBytes) return Protocol.result(Status.Deferred);
    const { found, reads } = yield* state.store.get(state.scope, kind, Protocol.toHex(key));
    counters.r2Reads += reads;
    if (Option.isNone(found)) return Protocol.result(Status.NotFound);
    if (found.value.source === "edge") counters.edgeHits++;
    if (overflowsResponse(state, found.value.bytes)) return Protocol.result(Status.Deferred);
    response.bytes += found.value.bytes.length;
    counters.bytesOut += found.value.bytes.length;
    countHit(counters, kind);
    return Protocol.result(Status.Ok, found.value.bytes);
  });

const getObject = (state: BatchState, kind: "o" | "z", key: Uint8Array) => {
  state.counters.objectGets++;
  return read(state, kind, key);
};

const getKv = (state: BatchState, key: Uint8Array) => {
  state.counters.kvGets++;
  return read(state, "k", key);
};

const getList = (state: BatchState, key: Uint8Array) =>
  Effect.gen(function* () {
    state.counters.kvGets++;
    return yield* read(state, "l", yield* listKey(state.session, key));
  });

const getBundle = (state: BatchState, key: Uint8Array) =>
  Effect.gen(function* () {
    state.counters.bundleGets++;
    const bundle = yield* read(state, "b", key);
    if (bundle.status !== Status.NotFound) return bundle;
    const kv = yield* read(state, "k", key);
    if (kv.status !== Status.Ok) return kv;
    return Protocol.result(Status.Ok, Protocol.encodeBundle({ kv: kv.body, objects: [] }));
  });

const putImmutable = (state: BatchState, kind: "o" | "z", key: Uint8Array, body: Uint8Array) =>
  Effect.gen(function* () {
    state.counters.r2Reads++;
    const written = yield* state.store.putObject(state.scope, kind, Protocol.toHex(key), body);
    if (written) stored(state.counters, body);
    return Protocol.result(Status.Ok);
  });

const putObject = (state: BatchState, key: Uint8Array, body: Uint8Array) =>
  Effect.gen(function* () {
    state.counters.objectPuts++;
    const matches = Protocol.equalBytes(yield* sha256(body), key);
    if (!matches) return invalid(state.counters);
    return yield* putImmutable(state, "o", key, body);
  });

const putPacked = (state: BatchState, key: Uint8Array, body: Uint8Array) =>
  Effect.gen(function* () {
    state.counters.objectPuts++;
    if (!Protocol.isPacked(body)) return invalid(state.counters);
    const matches = yield* plainMatchesId(key, body);
    if (!matches) return invalid(state.counters);
    return yield* putImmutable(state, "z", key, body);
  });

const putList = (state: BatchState, key: Uint8Array, body: Uint8Array) =>
  Effect.gen(function* () {
    const valid = yield* decodes(Protocol.decodeKv, body);
    if (!valid) return invalid(state.counters);
    state.counters.kvPuts++;
    stored(state.counters, body);
    const hex = Protocol.toHex(yield* listKey(state.session, key));
    yield* state.store.put(state.scope, "l", hex, body);
    return Protocol.result(Status.Ok);
  });

const putKvOrBundle = (state: BatchState, kind: "k" | "b", key: Uint8Array, body: Uint8Array) =>
  Effect.gen(function* () {
    const decode = kind === "k" ? Protocol.decodeKv : Protocol.decodeBundle;
    const valid = yield* decodes(decode, body);
    if (!valid) return invalid(state.counters);
    if (kind === "k") state.counters.kvPuts++;
    else state.counters.bundlePuts++;
    stored(state.counters, body);
    yield* state.store.put(state.scope, kind, Protocol.toHex(key), body);
    return Protocol.result(Status.Ok);
  });

const dispatch = (state: BatchState, { op, key, body }: Protocol.BatchOp) => {
  switch (op) {
    case Op.GetObject:
      return getObject(state, "o", key);
    case Op.GetPacked:
      return getObject(state, "z", key);
    case Op.PutPacked:
      return putPacked(state, key, body);
    case Op.GetKv:
      return getKv(state, key);
    case Op.GetList:
      return getList(state, key);
    case Op.PutList:
      return putList(state, key, body);
    case Op.GetBundle:
      return getBundle(state, key);
    case Op.PutObject:
      return putObject(state, key, body);
    case Op.PutKv:
      return putKvOrBundle(state, "k", key, body);
    case Op.PutBundle:
      return putKvOrBundle(state, "b", key, body);
  }
};

const storeFailed = (error: { readonly cause: unknown }) =>
  Effect.logWarning("store error", error.cause).pipe(Effect.as(Protocol.result(Status.Error)));

const runOp = (state: BatchState, batchOp: Protocol.BatchOp) =>
  Effect.gen(function* () {
    if (isDenied(state, batchOp.op)) {
      state.counters.denied++;
      return Protocol.result(Status.Denied);
    }
    return yield* dispatch(state, batchOp);
  }).pipe(Effect.catchTag("StoreError", storeFailed));

export const runBatch = (
  session: SessionClaims,
  scope: Scope,
  ops: ReadonlyArray<Protocol.BatchOp>,
  options: { readonly storageFull: boolean },
) =>
  Effect.gen(function* () {
    const store = yield* ObjectStore;
    const counters = emptyCounters();
    counters.ops = ops.length;
    const state: BatchState = {
      session,
      scope,
      store,
      storageFull: options.storageFull,
      counters,
      response: { bytes: 0 },
    };
    const results = yield* Effect.forEach(ops, (batchOp) => runOp(state, batchOp), {
      concurrency: BATCH_OP_CONCURRENCY,
    });
    return { results, counters } satisfies BatchOutcome;
  });
