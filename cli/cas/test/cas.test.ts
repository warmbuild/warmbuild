import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Protocol } from "@warmbuild/api";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Cas, namedObjectIds, sha256 } from "../src/cas.ts";
import { FakeStore } from "../src/fake-transport.ts";
import { LocalStore } from "../src/local-store.ts";
import { defaultRemoteOptions, Remote } from "../src/remote.ts";
import { pack, unpack } from "@warmbuild/core/packing";
import { decodeList, encodeList } from "../src/preload.ts";
import { Stats } from "../src/stats.ts";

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
  return Cas.layer({ readOnly: options.readOnly === true }).pipe(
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

// An entry's value as Xcode writes it: a protobuf message that names each object by Xcode's own
// 65-byte digest (field 1) and by the id the server gave it (field 2).
const xcodeValue = (ids: ReadonlyArray<Uint8Array>) => {
  const outputs = ids.flatMap((id) => {
    const digest = [0x0a, 65, 0, ...sha256(id), ...sha256(sha256(id))];
    const named = [...digest, 0x12, 32, ...id];
    const inner = [0x12, named.length, ...named];
    return [0x12, inner.length, ...inner];
  });
  return new Uint8Array([0x0a, 4, 0x0a, 2, 2, 0, ...outputs]);
};

// What a compile by Xcode leaves: an entry whose value names two roots, each naming a leaf.
const fillLikeXcode = (cas: Cas["Service"], name: string) =>
  Effect.gen(function* () {
    const leaves = [yield* cas.put([], text(`${name} a`)), yield* cas.put([], text(`${name} b`))];
    const roots = [
      yield* cas.put([leaves[0]!], text(`${name} root a`)),
      yield* cas.put([leaves[1]!], text(`${name} root b`)),
    ];
    yield* cas.putKv(text(`${name} key`), new Map([["value", xcodeValue(roots)]]));
    return { leaves, roots };
  });

const isObjectRead = (op: Protocol.BatchOp) => op.op === Protocol.Op.GetPacked;

describe("client store", () => {
  it("finds the object ids inside the value Xcode stores", () => {
    const ids = [sha256("one"), sha256("two")];
    expect(namedObjectIds(xcodeValue(ids))).toEqual(ids);
    expect(namedObjectIds(ids[0]!)).toEqual([ids[0]]);
    expect(namedObjectIds(text("not an id"))).toEqual([]);
  });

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
    // The roots in one request, then the leaves they name in another.
    expect(store.batches.filter((batch) => batch.some(isObjectRead))).toHaveLength(2);
  });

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
    // Six reads to a request (what a Worker serves at once), many requests at a time.
    expect(store.batches.length).toBeLessThanOrEqual(100);
    expect(Math.max(...store.batches.map((b) => b.length))).toBeLessThanOrEqual(6);
  });

  it("preloads the entries a list names, with their objects, before anything asks", async () => {
    const store = new FakeStore();
    const filled = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const ids = yield* fillLikeXcode(cas, "a");
        yield* cas.flush("5 seconds");
        const listKey = sha256("the job's list");
        expect(yield* cas.writeList(listKey, encodeList(cas.usedKeys()))).toBe(true);
        return { ids, listKey };
      }),
    );
    store.batches.length = 0;
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        const list = yield* cas.readList(filled.listKey);
        yield* cas.preload(decodeList(list!));
        const readsOfThePreload = store.reads;
        expect(yield* cas.getKv(text("a key"))).toBeDefined();
        const ids = [...filled.ids.roots, ...filled.ids.leaves];
        for (const id of ids) expect(yield* cas.get(id)).toBeDefined();
        expect(store.reads).toBe(readsOfThePreload);
        expect(stats.snapshot().preloadedEntries).toBe(1);
        expect(stats.snapshot().kvLocalHits).toBe(1);
        expect(stats.snapshot().casLocalHits).toBe(4);
      }),
    );
  });

  it("goes on preloading past an entry whose object cannot be unpacked", async () => {
    const store = new FakeStore();
    const filled = await run(client(store, { canWrite: true }), (cas) =>
      Effect.gen(function* () {
        const bad = yield* fillLikeXcode(cas, "bad");
        yield* fillLikeXcode(cas, "good");
        yield* cas.flush("5 seconds");
        return { bad, keys: cas.usedKeys() };
      }),
    );
    // A zstd object that claims no length: node's zlib throws for it instead of calling back.
    const empty = new Uint8Array([Protocol.Packing.Zstd, 0, 0, 0, 0, 0x28, 0xb5, 0x2f, 0xfd, 1]);
    store.objects.set(Protocol.toHex(filled.bad.roots[0]!), empty);
    await run(client(store, { canWrite: false }), (cas, stats) =>
      Effect.gen(function* () {
        expect(yield* unpack(empty)).toBeUndefined();
        yield* cas.preload(filled.keys);
        expect(stats.snapshot().preloadedEntries).toBe(2);
        expect(stats.snapshot().verifyFailures).toBe(1);
        expect(yield* cas.getKv(text("good key"))).toBeDefined();
        expect(yield* cas.get(filled.bad.roots[0]!)).toBeUndefined();
      }),
    );
  });

  it("takes no more object ids from one value than a compile leaves", () => {
    const field = [0x12, 32, ...new Uint8Array(32).fill(5)];
    const value = new Uint8Array(Array.from({ length: 1000 }, () => field).flat());
    expect(namedObjectIds(value).length).toBe(256);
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
        // Counted by its reason: the account, not the network the retried failure was.
        expect(stats.snapshot()).toMatchObject({ failedAccount: 1, failedNetwork: 0 });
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
    // The objects compress to a few bytes each; this lets two or three into one response.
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
