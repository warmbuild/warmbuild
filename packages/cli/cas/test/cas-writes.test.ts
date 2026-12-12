import { describe, expect, it } from "@effect/vitest";
import { Protocol } from "@warmbuild/api";
import { Effect } from "effect";
import { pack, unpack } from "@warmbuild/core/packing";
import { sha256 } from "../src/cas-keys.ts";
import { FakeStore } from "../src/transport/fake-transport.ts";
import { client, fill, run, text } from "./cas-harness.ts";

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
    expect(store.objects.size + store.kv.size).toBe(0);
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
    expect(store.objects.size + store.kv.size).toBe(0);
  });

  it("uploads an object compressed and reads it back whole", async () => {
    const store = new FakeStore();
    const blob = text("the same line of a compiler's output\n".repeat(2000));
    const id = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const id = yield* cas.put([], blob);
        yield* cas.flush("5 seconds");
        return id;
      }),
    );
    const stored = store.objects.get(Protocol.toHex(id))!;
    expect(stored[0]).toBe(Protocol.Packing.Zstd);
    expect(stored.length).toBeLessThan(blob.length / 10);
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        expect((yield* cas.get(id))?.blob).toEqual(blob);
        expect(stats.snapshot().bytesDown).toBe(stored.length);
      }),
    );
  });

  it("counts the writes refused for a used-up storage quota", async () => {
    const store = new FakeStore();
    store.storageFull = true;
    await run(client(store, { canWrite: true }), (cas, stats) =>
      Effect.gen(function* () {
        yield* cas.put([], text("an object the account has no room for"));
        yield* cas.flush("5 seconds");
        expect(stats.snapshot().deniedWrites).toBe(1);
        expect(stats.snapshot().lostWrites).toBe(1);
      }),
    );
    expect(store.objects.size).toBe(0);
  });

  it("stores an object too small to shrink as it is", async () => {
    const packed = await Effect.runPromise(pack(text("tiny")));
    expect(packed[0]).toBe(Protocol.Packing.Plain);
    expect(await Effect.runPromise(unpack(packed))).toEqual(text("tiny"));
    expect(await Effect.runPromise(unpack(new Uint8Array([9, 1, 2])))).toBeUndefined();
  });

  it("never sends a read in the same request as an upload", async () => {
    const store = new FakeStore();
    store.latencyMs = 5;
    await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const indexes = Array.from({ length: 20 }, (_, index) => index);
        const uploads = indexes.map((index) => cas.put([], text(`object ${index}`)));
        const reads = indexes.map((index) => cas.get(sha256(`missing ${index}`)));
        yield* Effect.all([...uploads, ...reads], { concurrency: "unbounded" });
        yield* cas.flush("5 seconds");
      }),
    );
    const isUpload = (op: Protocol.BatchOp) => op.body.length > 0;
    const mixed = store.batches.filter((batch) => batch.some(isUpload) && !batch.every(isUpload));
    expect(store.objects.size).toBe(20);
    expect(store.reads).toBe(20);
    expect(mixed).toEqual([]);
  });
});
