import { describe, expect, it } from "@effect/vitest";
import { Protocol } from "@warmbuild/api";
import { Effect } from "effect";
import { unpack } from "@warmbuild/core/packing";
import { sha256 } from "../src/cas-keys.ts";
import { FakeStore } from "../src/transport/fake-transport.ts";
import { decodeList, encodeList } from "../src/preload.ts";
import { client, fillLikeXcode, run, text } from "./cas-harness.ts";

describe("client store", () => {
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
});
