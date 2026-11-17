import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Protocol } from "@warmbuild/api";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Cas, sha256 } from "../src/Cas.ts";
import { FakeStore } from "../src/FakeTransport.ts";
import { LocalStore } from "../src/LocalStore.ts";
import { defaultRemoteOptions, Remote } from "../src/Remote.ts";
import { Stats } from "../src/Stats.ts";

const text = (s: string) => new TextEncoder().encode(s);

const client = (
  store: FakeStore,
  options: { canWrite: boolean; dir?: string; readOnly?: boolean },
) => {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "warmbuild-"));
  const transport = store.layer({ canWrite: options.canWrite });
  const local = LocalStore.layer(dir).pipe(Layer.provide(NodeServices.layer));
  const base = Layer.mergeAll(local, Stats.layer, transport);
  const remote = Remote.layer({ ...defaultRemoteOptions, cooldown: "1 minute" }).pipe(
    Layer.provide(base),
  );
  return Cas.layer(undefined, { readOnly: options.readOnly === true }).pipe(
    Layer.provideMerge(Layer.mergeAll(base, remote)),
  );
};

const run = <A>(
  layer: ReturnType<typeof client>,
  f: (cas: Cas["Service"], stats: Stats["Service"]) => Effect.Effect<A>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* f(yield* Cas, yield* Stats);
    }).pipe(Effect.provide(layer)),
  );

// What a compile leaves: two objects, the root naming the leaf, and an entry naming the root.
const fill = (cas: Cas["Service"], name: string) =>
  Effect.gen(function* () {
    const leaf = yield* cas.put([], text(`${name} leaf`));
    const root = yield* cas.put([leaf], text(`${name} root`));
    yield* cas.putKv(text(`${name} key`), new Map([["output", root]]));
    return { leaf, root };
  });

describe("client store", () => {
  it("lets a read-only build read back what it wrote, without writing remotely", async () => {
    const store = new FakeStore();
    const ids = await run(client(store, { canWrite: false }), (cas) =>
      Effect.gen(function* () {
        const ids = yield* fill(cas, "a");
        yield* cas.flush("5 seconds");
        const got = yield* cas.get(ids.root);
        const kv = yield* cas.getKv(text("a key"));
        expect(got?.refs).toEqual([ids.leaf]);
        expect(kv?.get("output")).toEqual(ids.root);
        return ids;
      }),
    );
    expect(ids.root).toHaveLength(32);
    expect(store.objects.size + store.kv.size + store.bundles.size).toBe(0);
  });

  it("does not upload with --read-only even when the credential may write", async () => {
    const store = new FakeStore();
    const writer = await run(client(store, { canWrite: true, readOnly: true }), (cas) =>
      Effect.gen(function* () {
        yield* fill(cas, "a");
        yield* cas.flush("5 seconds");
        return yield* cas.writer;
      }),
    );
    expect(writer).toBe(false);
    expect(store.objects.size + store.kv.size + store.bundles.size).toBe(0);
  });

  it("serves a fresh build from one bundle read per entry", async () => {
    const store = new FakeStore();
    const ids = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const ids = yield* fill(cas, "b");
        yield* cas.flush("5 seconds");
        return ids;
      }),
    );
    expect(store.objects.size).toBe(2);
    expect(store.kv.size).toBe(1);
    expect(store.bundles.size).toBe(1);

    const before = store.reads;
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        const kv = yield* cas.getKv(text("b key"));
        expect(kv?.get("output")).toEqual(ids.root);
        expect((yield* cas.get(ids.root))?.blob).toEqual(text("b root"));
        expect((yield* cas.get(ids.leaf))?.blob).toEqual(text("b leaf"));
        expect(stats.snapshot().kvBundleHits).toBe(1);
      }),
    );
    expect(store.reads - before).toBe(1);
  });

  it("falls back to single objects when the bundle is missing", async () => {
    const store = new FakeStore();
    const ids = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const ids = yield* fill(cas, "c");
        yield* cas.flush("5 seconds");
        return ids;
      }),
    );
    store.bundles.clear();
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        expect((yield* cas.getKv(text("c key")))?.get("output")).toEqual(ids.root);
        expect((yield* cas.get(ids.root))?.refs).toEqual([ids.leaf]);
        expect(stats.snapshot().kvRemoteHits).toBe(1);
        expect(stats.snapshot().casRemoteHits).toBe(1);
      }),
    );
  });

  it("treats an object that does not match its id as a miss", async () => {
    const store = new FakeStore();
    const ids = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const ids = yield* fill(cas, "d");
        yield* cas.flush("5 seconds");
        return ids;
      }),
    );
    store.corrupt.add(Protocol.toHex(ids.leaf));
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        expect(yield* cas.get(ids.leaf)).toBeUndefined();
        expect(stats.snapshot().verifyFailures).toBe(1);
      }),
    );
  });

  it("drops a bundled object that does not match its id", async () => {
    const store = new FakeStore();
    const leaf = Protocol.encodeObject({ refs: [], blob: text("real") });
    const id = sha256(leaf);
    const kv = Protocol.encodeKv(new Map([["output", id]]));
    store.bundles.set(
      Protocol.toHex(sha256(text("e key"))),
      Protocol.encodeBundle({ kv, objects: [{ id, bytes: text("forged") }] }),
    );
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        expect((yield* cas.getKv(text("e key")))?.get("output")).toEqual(id);
        expect(yield* cas.get(id)).toBeUndefined();
        expect(stats.snapshot().verifyFailures).toBe(1);
      }),
    );
  });

  it("batches concurrent reads into few HTTP requests", async () => {
    const store = new FakeStore();
    store.latencyMs = 20;
    await run(client(store, { canWrite: false }), (cas) =>
      Effect.forEach(
        Array.from({ length: 500 }, (_, i) => sha256(`missing ${i}`)),
        (id) => cas.get(id),
        { concurrency: "unbounded" },
      ),
    );
    expect(store.reads).toBe(500);
    expect(store.batches.length).toBeLessThanOrEqual(8);
    expect(Math.max(...store.batches.map((b) => b.length))).toBeLessThanOrEqual(128);
  });

  it("retries a failed request, then answers misses when the service is down", async () => {
    const store = new FakeStore();
    store.failNext = 1;
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        expect(yield* cas.get(sha256("x"))).toBeUndefined();
        expect(stats.snapshot().httpFailures).toBe(0);
        store.unavailable = true;
        expect(yield* cas.getKv(text("anything"))).toBeUndefined();
        expect(stats.snapshot().httpFailures).toBe(1);
        // The remote tier is now off: no more requests, local writes still work.
        const id = yield* cas.put([], text("local"));
        expect((yield* cas.get(id))?.blob).toEqual(text("local"));
      }),
    );
  });

  it("keeps the local tier across a restart", async () => {
    const store = new FakeStore();
    const dir = mkdtempSync(join(tmpdir(), "warmbuild-"));
    const id = await run(client(store, { canWrite: false, dir }), (cas) =>
      cas.put([], text("survives")),
    );
    store.unavailable = true;
    await run(client(store, { canWrite: false, dir }), (cas) =>
      Effect.gen(function* () {
        expect((yield* cas.get(id))?.blob).toEqual(text("survives"));
      }),
    );
  });

  it("asks again for reads the service deferred", async () => {
    const store = new FakeStore();
    const ids = await run(client(store, { canWrite: true }), (cas) =>
      Effect.forEach(
        Array.from({ length: 20 }, (_, i) => i),
        (i) => cas.put([], new Uint8Array(1000).fill(i)),
        { concurrency: "unbounded" },
      ).pipe(Effect.tap(() => cas.flush("5 seconds"))),
    );
    store.maxResponseBytes = 3000;
    const batches = store.batches.length;
    const [found, stats] = await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.forEach(ids, (id) => cas.get(id), { concurrency: "unbounded" }).pipe(
        Effect.map((r) => [r, stats.snapshot()] as const),
      ),
    );
    expect(found.every((o) => o !== undefined)).toBe(true);
    expect(stats.casMisses).toBe(0);
    expect(stats.deferred).toBeGreaterThan(0);
    expect(store.batches.length - batches).toBeGreaterThan(1);
  });
});
