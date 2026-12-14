import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { bindingsLayer, type WorkerBindings } from "../src/bindings.ts";
import { ObjectStore, orderRegions, type Scope } from "../src/object-store.ts";
import { testEnv } from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

const fakeBucket = () => {
  const objects = new Map<string, { bytes: Uint8Array; uploaded: Date }>();
  let puts = 0;
  const bucket = {
    head: async (key: string) =>
      objects.has(key) ? { uploaded: objects.get(key)!.uploaded } : null,
    get: async (key: string) => {
      const o = objects.get(key);
      if (!o) return null;
      return {
        uploaded: o.uploaded,
        arrayBuffer: async () => o.bytes.slice().buffer,
        body: { cancel: async () => undefined },
      };
    },
    put: async (key: string, bytes: Uint8Array) => {
      puts++;
      objects.set(key, { bytes, uploaded: new Date() });
    },
  };
  const age = (key: string, days: number) => {
    objects.get(key)!.uploaded = new Date(Date.now() - days * DAY);
  };
  return { bucket: bucket as unknown as R2Bucket, objects, age, puts: () => puts };
};

const run = <A, E>(
  buckets: Partial<WorkerBindings>,
  f: (s: ObjectStore["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* f(yield* ObjectStore);
    }).pipe(
      Effect.provide(
        ObjectStore.layer.pipe(Layer.provide(bindingsLayer({ ...testEnv, ...buckets }))),
      ),
    ),
  );

const enam: Scope = { tenantId: "t1", regions: ["enam"] };

describe("expiry invariant", () => {
  it("treats KV entries and bundles older than 7 days as misses", async () => {
    const fake = fakeBucket();
    const env = { STORE_ENAM: fake.bucket };
    await run(env, (s) => s.put(enam, "k", "aa", new Uint8Array([1])));
    expect(Option.isSome((await run(env, (s) => s.get(enam, "k", "aa"))).found)).toBe(true);
    fake.age("t/t1/k/aa", 8);
    expect(Option.isNone((await run(env, (s) => s.get(enam, "k", "aa"))).found)).toBe(true);
  });

  it("uploads an object again when the stored copy is older than 7 days", async () => {
    const fake = fakeBucket();
    const env = { STORE_ENAM: fake.bucket };
    const put = (s: ObjectStore["Service"]) => s.putObject(enam, "o", "bb", new Uint8Array([2]));
    expect(await run(env, put)).toBe(true);
    expect(await run(env, put)).toBe(false);
    fake.age("t/t1/o/bb", 6);
    expect(await run(env, put)).toBe(false);
    fake.age("t/t1/o/bb", 8);
    expect(await run(env, put)).toBe(true);
    expect(fake.puts()).toBe(2);
  });
});

describe("regions", () => {
  it("starts with the region on the caller's continent, then the tenant's order", () => {
    expect(orderRegions(["enam", "weur"], "EU")).toEqual(["weur", "enam"]);
    expect(orderRegions(["enam", "weur"], "NA")).toEqual(["enam", "weur"]);
    expect(orderRegions(["enam", "weur"], "AS")).toEqual(["enam", "weur"]);
    expect(orderRegions(["enam"], "EU")).toEqual(["enam"]);
    expect(orderRegions(["weur", "enam"], undefined)).toEqual(["weur", "enam"]);
  });

  it("writes to the nearest region, reads others on a miss and copies objects back", async () => {
    const us = fakeBucket();
    const eu = fakeBucket();
    const env: Partial<WorkerBindings> = { STORE_ENAM: us.bucket, STORE_WEUR: eu.bucket };
    const fromUs: Scope = { tenantId: "t2", regions: ["enam", "weur"] };
    const fromEu: Scope = { tenantId: "t2", regions: ["weur", "enam"] };
    await run(env, (s) => s.putObject(fromUs, "o", "cc", new Uint8Array([3])));
    await run(env, (s) => s.put(fromUs, "k", "dd", new Uint8Array([4])));
    expect([...us.objects.keys()].sort()).toEqual(["t/t2/k/dd", "t/t2/o/cc"]);
    expect(eu.objects.size).toBe(0);

    await us.bucket.put("t/t2/o/ff", new Uint8Array([6]));
    const object = await run(env, (s) => s.get(fromEu, "o", "ff"));
    expect(Option.getOrUndefined(object.found)?.source).toBe("r2-remote");
    expect(object.reads).toBe(2);
    expect(eu.objects.has("t/t2/o/ff")).toBe(true);

    expect(Option.isSome((await run(env, (s) => s.get(fromEu, "k", "dd"))).found)).toBe(true);
    expect(eu.objects.has("t/t2/k/dd")).toBe(false);
  });

  it("ignores regions this deployment has no bucket for", async () => {
    const us = fakeBucket();
    const env = { STORE_ENAM: us.bucket };
    const scope: Scope = { tenantId: "t3", regions: ["apac", "enam"] };
    await run(env, (s) => s.put(scope, "b", "ee", new Uint8Array([5])));
    expect(us.objects.has("t/t3/b/ee")).toBe(true);
  });
});

describe("edge cache", () => {
  it("answers objects from the edge, never KV entries", async () => {
    const us = fakeBucket();
    const env = { STORE_ENAM: us.bucket };
    const scope: Scope = { tenantId: "t4", regions: ["enam"] };
    await run(env, (s) => s.putObject(scope, "o", "gg", new Uint8Array([7])));
    await run(env, (s) => s.put(scope, "k", "hh", new Uint8Array([8])));
    us.objects.clear();

    const object = await run(env, (s) => s.get(scope, "o", "gg"));
    expect(Option.getOrUndefined(object.found)?.source).toBe("edge");
    expect(object.reads).toBe(0);
    const kv = await run(env, (s) => s.get(scope, "k", "hh"));
    expect([Option.isNone(kv.found), kv.reads]).toEqual([true, 1]);
  });
});
