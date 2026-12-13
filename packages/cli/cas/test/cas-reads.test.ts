import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Protocol } from "@warmbuild/api";
import { Effect } from "effect";
import { sha256 } from "../src/cas-keys.ts";
import { FakeStore } from "../src/transport/fake-transport.ts";
import { client, fill, fillLikeXcode, isObjectRead, run, text } from "./cas-harness.ts";

describe("client store", () => {
  it("fetches an entry's objects before Xcode asks", async () => {
    const store = new FakeStore();
    const ids = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const ids = yield* fillLikeXcode(cas, "a");
        yield* cas.flush("5 seconds");
        return ids;
      }),
    );
    store.batches.length = 0;
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        expect(yield* cas.getKv(text("a key"))).toBeDefined();
        yield* Effect.sleep("200 millis");
        expect(store.batches.flat().filter(isObjectRead)).toHaveLength(4);
        for (const id of [...ids.roots, ...ids.leaves]) expect(yield* cas.get(id)).toBeDefined();
        expect(stats.snapshot().casLocalHits).toBe(4);
      }),
    );
    expect(store.batches.filter((batch) => batch.some(isObjectRead))).toHaveLength(2);
  });

  it("reads an entry and then its objects from the remote tier", async () => {
    const store = new FakeStore();
    const ids = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const ids = yield* fill(cas, "c");
        yield* cas.flush("5 seconds");
        return ids;
      }),
    );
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

  it("batches concurrent reads into HTTP requests", async () => {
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
    expect(store.batches.length).toBeLessThanOrEqual(100);
    expect(Math.max(...store.batches.map((b) => b.length))).toBeLessThanOrEqual(6);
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
        expect(stats.snapshot()).toMatchObject({ failedAccount: 1, failedNetwork: 0 });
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
    store.maxResponseBytes = 50;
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
