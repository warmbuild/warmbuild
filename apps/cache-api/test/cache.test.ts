import { Protocol } from "@warmbuild/api";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Counters } from "../src/usage.ts";
import {
  batch,
  exchange,
  kvKey,
  makeTestApp,
  object,
  seedCacheTenants,
  seedToken,
  session,
} from "./helpers.ts";

const { Op, Status } = Protocol;
const EMPTY = new Uint8Array(0);

beforeAll(seedCacheTenants);

describe("batch", () => {
  it("stores and returns objects, KV entries and bundles in one request", async () => {
    const { app, events } = makeTestApp();
    const { token } = await session(app);
    const leaf = await object("leaf");
    const root = await object("root", [leaf.id]);
    const key = await kvKey("action-1");
    const kv = Protocol.encodeKv(new Map([["value", root.id]]));
    const bundle = Protocol.encodeBundle({ kv, objects: [root, leaf] });

    const put = await batch(app, token, [
      { op: Op.PutObject, key: leaf.id, body: leaf.bytes },
      { op: Op.PutObject, key: root.id, body: root.bytes },
      { op: Op.PutKv, key, body: kv },
      { op: Op.PutBundle, key, body: bundle },
    ]);
    expect(put.results.map((r) => r.status)).toEqual([Status.Ok, Status.Ok, Status.Ok, Status.Ok]);

    const get = await batch(app, token, [
      { op: Op.GetObject, key: root.id, body: EMPTY },
      { op: Op.GetKv, key, body: EMPTY },
      { op: Op.GetBundle, key, body: EMPTY },
      { op: Op.GetObject, key: new Uint8Array(32), body: EMPTY },
    ]);
    expect(get.results.map((r) => r.status)).toEqual([
      Status.Ok,
      Status.Ok,
      Status.Ok,
      Status.NotFound,
    ]);
    expect(get.results[0]!.body).toEqual(root.bytes);
    expect(Protocol.decodeKv(get.results[1]!.body).get("value")).toEqual(root.id);
    expect(Protocol.decodeBundle(get.results[2]!.body).objects).toHaveLength(2);

    const last = events.filter((e) => e.kind === "batch").at(-1)!;
    expect(last.counters.ops).toBe(4);
    expect((last.counters.r2Reads ?? 0) + (last.counters.edgeHits ?? 0)).toBe(4);
    expect(last.counters.bundleHits).toBe(1);
  });

  it("fits a usage row's counters in Analytics Engine's 20 doubles", () => {
    expect(Counters.length).toBeLessThanOrEqual(20);
  });

  it("counts toward storage only the bytes it stores", async () => {
    const { app, events } = makeTestApp();
    const { token } = await session(app);
    const a = await object("a");
    const put = { op: Op.PutObject, key: a.id, body: a.bytes };
    await batch(app, token, [put]);
    await batch(app, token, [put]);
    const batches = events.filter((e) => e.kind === "batch");
    expect(batches.map((e) => e.counters.bytesIn)).toEqual([a.bytes.length, 0]);
  });

  it("refuses an object whose bytes do not hash to its id", async () => {
    const { app } = makeTestApp();
    const { token } = await session(app);
    const a = await object("a");
    const r = await batch(app, token, [
      { op: Op.PutObject, key: new Uint8Array(32).fill(7), body: a.bytes },
    ]);
    expect(r.results[0]!.status).toBe(Status.Invalid);
  });

  it("keeps a packed object as its writer packed it, and refuses bytes that are not one", async () => {
    const { app } = makeTestApp();
    const { token } = await session(app);
    const key = new Uint8Array(32).fill(7);
    const zstdFrame = [0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3];
    const packed = new Uint8Array([Protocol.Packing.Zstd, 3, 0, 0, 0, ...zstdFrame]);
    const noFrame = new Uint8Array([Protocol.Packing.Zstd, 3, 0, 0, 0, 1, 2, 3]);
    const put = await batch(app, token, [
      { op: Op.PutPacked, key, body: packed },
      { op: Op.PutPacked, key: new Uint8Array(32).fill(8), body: new Uint8Array([9, 1]) },
      { op: Op.PutPacked, key: new Uint8Array(32).fill(9), body: EMPTY },
      { op: Op.PutPacked, key: new Uint8Array(32).fill(10), body: noFrame },
    ]);
    const invalid = [Status.Invalid, Status.Invalid, Status.Invalid];
    expect(put.results.map((result) => result.status)).toEqual([Status.Ok, ...invalid]);
    const get = await batch(app, token, [
      { op: Op.GetPacked, key, body: EMPTY },
      { op: Op.GetObject, key, body: EMPTY },
    ]);
    expect(get.results[0]!.body).toEqual(packed);
    expect(get.results[1]!.status).toBe(Status.NotFound);
  });

  it("refuses a plain packed object whose bytes do not hash to its id", async () => {
    const { app } = makeTestApp();
    const { token } = await session(app);
    const a = await object("plain");
    const packed = new Uint8Array([Protocol.Packing.Plain, ...a.bytes]);
    const put = await batch(app, token, [
      { op: Op.PutPacked, key: a.id, body: packed },
      { op: Op.PutPacked, key: new Uint8Array(32).fill(11), body: packed },
    ]);
    expect(put.results.map((result) => result.status)).toEqual([Status.Ok, Status.Invalid]);
  });

  it("keeps a repository's list for that repository alone", async () => {
    const { app } = makeTestApp();
    const writer = await session(app);
    const key = await kvKey("the job's list");
    const list = Protocol.encodeKv(new Map([["keys", new Uint8Array(32).fill(1)]]));
    const put = await batch(app, writer.token, [{ op: Op.PutList, key, body: list }]);
    expect(put.results[0]!.status).toBe(Status.Ok);

    const pullRequest = await session(app, {
      ref: "refs/pull/1/merge",
      event_name: "pull_request",
    });
    const own = await batch(app, pullRequest.token, [
      { op: Op.GetList, key, body: EMPTY },
      { op: Op.PutList, key, body: list },
      { op: Op.GetKv, key, body: EMPTY },
    ]);
    expect(own.results[0]!.body).toEqual(list);
    expect(own.results.slice(1).map((r) => r.status)).toEqual([Status.Denied, Status.NotFound]);

    const neighbour = await session(app, { repository: "acme/other" });
    const other = await batch(app, neighbour.token, [{ op: Op.GetList, key, body: EMPTY }]);
    expect(other.results[0]!.status).toBe(Status.NotFound);

    await seedToken("1001", "wbt_lists", { canWrite: true });
    const developer = (await exchange(app, { kind: "apiToken", token: "wbt_lists" })).body;
    const none = await batch(app, developer.token, [
      { op: Op.GetList, key, body: EMPTY },
      { op: Op.PutList, key, body: list },
    ]);
    expect(none.results.map((r) => r.status)).toEqual([Status.Denied, Status.Denied]);
  });
});
