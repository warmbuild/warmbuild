import { Protocol } from "@warmbuild/api";
import { signJson } from "@warmbuild/backend/crypto";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import { DefaultBranch } from "../src/github.ts";
import { Counters } from "../src/usage.ts";
import {
  batch,
  exchange,
  kvKey,
  makeTestApp,
  object,
  oidcToken,
  otherKey,
  seedTenant,
  seedToken,
  session,
  testEnv,
} from "./helpers.ts";

const { Op, Status } = Protocol;
const EMPTY = new Uint8Array(0);

beforeAll(async () => {
  await seedTenant("1001", "acme");
  await seedTenant("2002", "globex");
  await seedTenant("3003", "pending-co", { status: "pending" });
  await seedTenant("4004", "revoked-co", { status: "revoked" });
  await seedTenant("5005", "custom", {
    rules: [{ repository: "custom/*", ref: "refs/heads/release/*" }],
  });
  await seedTenant("6006", "spender", { overQuota: "egress" });
  await seedTenant("7007", "hoarder", { overQuota: "storage" });
});

describe("session exchange", () => {
  it("gives a writer session to the default branch of an approved tenant", async () => {
    const { app } = makeTestApp();
    const s = await session(app);
    expect(s.tenant).toBe("acme");
    expect(s.tenantId).toBe("1001");
    expect(s.canWrite).toBe(true);
    expect(s.expiresAt - Date.now()).toBeLessThanOrEqual(2 * 60 * 60 * 1000);
  });

  it("makes other branches and pull requests read-only", async () => {
    const { app } = makeTestApp();
    expect((await session(app, { ref: "refs/heads/feature" })).canWrite).toBe(false);
    expect(
      (await session(app, { ref: "refs/pull/1/merge", event_name: "pull_request" })).canWrite,
    ).toBe(false);
    expect((await session(app, { event_name: "pull_request_target" })).canWrite).toBe(false);
  });

  it("writes only from events that build trusted code, even on the default branch", async () => {
    const { app } = makeTestApp();
    for (const event_name of ["push", "schedule", "workflow_dispatch"]) {
      expect((await session(app, { event_name })).canWrite).toBe(true);
    }
    for (const event_name of ["workflow_run", "issue_comment", "pull_request_review", "release"]) {
      expect((await session(app, { event_name })).canWrite).toBe(false);
    }
  });

  it("uses the repository's default branch when GitHub knows it", async () => {
    const { app } = makeTestApp({ overrides: { defaultBranch: DefaultBranch.fixed("trunk") } });
    expect((await session(app, { ref: "refs/heads/trunk" })).canWrite).toBe(true);
    expect((await session(app, { ref: "refs/heads/main" })).canWrite).toBe(false);
  });

  it("applies a tenant's own write rules", async () => {
    const { app } = makeTestApp();
    const owner = {
      repository_owner: "custom",
      repository_owner_id: "5005",
      repository: "custom/ios",
    };
    expect((await session(app, { ...owner, ref: "refs/heads/release/1.2" })).canWrite).toBe(true);
    expect((await session(app, { ...owner, ref: "refs/heads/main" })).canWrite).toBe(false);
  });

  it("answers not approved for pending, revoked and unknown accounts", async () => {
    const { app } = makeTestApp();
    for (const id of ["3003", "4004", "9999"]) {
      const r = await exchange(app, {
        kind: "oidc",
        token: await oidcToken({ repository_owner_id: id }),
      });
      expect(r.status).toBe(403);
      expect(r.body._tag).toBe("NotApproved");
    }
  });

  it("rejects bad OIDC tokens", async () => {
    const { app } = makeTestApp();
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      await oidcToken({ aud: "someone-else" }),
      await oidcToken({ iss: "https://evil.example" }),
      await oidcToken({ exp: now - 3600 }),
      await oidcToken({}, otherKey),
      "not.a.token",
    ];
    for (const token of bad)
      expect((await exchange(app, { kind: "oidc", token })).status).toBe(401);
  });

  it("exchanges API tokens, read-only unless made for writing, and refuses revoked or expired ones", async () => {
    const { app } = makeTestApp();
    await seedToken("1001", "wbt_reader");
    await seedToken("1001", "wbt_writer", { canWrite: true });
    await seedToken("1001", "wbt_revoked", { revoked: true });
    await seedToken("1001", "wbt_expired", { expiresAt: Date.now() - 1000 });
    expect((await exchange(app, { kind: "apiToken", token: "wbt_reader" })).body.canWrite).toBe(
      false,
    );
    expect((await exchange(app, { kind: "apiToken", token: "wbt_writer" })).body.canWrite).toBe(
      true,
    );
    expect((await exchange(app, { kind: "apiToken", token: "wbt_revoked" })).status).toBe(401);
    expect((await exchange(app, { kind: "apiToken", token: "wbt_expired" })).status).toBe(401);
    expect((await exchange(app, { kind: "apiToken", token: "wbt_unknown" })).status).toBe(401);
  });
});

describe("usage pool", () => {
  it("counts a public repository's sessions as open source and everything else as standard", async () => {
    const { app, events } = makeTestApp();
    await session(app, { repository_visibility: "public" });
    await session(app, { repository_visibility: "private" });
    await session(app, { repository_visibility: "internal" });
    await session(app);
    const pools = events.filter((e) => e.kind === "session").map((e) => e.pool);
    expect(pools).toEqual(["open-source", "standard", "standard", "standard"]);
  });
});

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
      // A packed object is not an object the API checked, and is not served as one.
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
      // A list is not an entry: no key reaches it through the entries.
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

  it("denies writes to read-only sessions but serves their reads", async () => {
    const { app } = makeTestApp();
    const writer = await session(app);
    const reader = await session(app, { ref: "refs/heads/feature" });
    const o = await object("shared");
    await batch(app, writer.token, [{ op: Op.PutObject, key: o.id, body: o.bytes }]);
    const r = await batch(app, reader.token, [
      { op: Op.PutObject, key: o.id, body: o.bytes },
      { op: Op.PutKv, key: await kvKey("k"), body: Protocol.encodeKv(new Map()) },
      { op: Op.GetObject, key: o.id, body: EMPTY },
    ]);
    expect(r.results.map((x) => x.status)).toEqual([Status.Denied, Status.Denied, Status.Ok]);
  });

  it("keeps tenants apart", async () => {
    const { app } = makeTestApp();
    const a = await session(app);
    const b = await session(app, {
      repository_owner: "globex",
      repository_owner_id: "2002",
      repository: "globex/app",
    });
    const o = await object("acme secret");
    const key = await kvKey("acme action");
    await batch(app, a.token, [
      { op: Op.PutObject, key: o.id, body: o.bytes },
      { op: Op.PutKv, key, body: Protocol.encodeKv(new Map([["v", o.id]])) },
    ]);
    const r = await batch(app, b.token, [
      { op: Op.GetObject, key: o.id, body: EMPTY },
      { op: Op.GetKv, key, body: EMPTY },
    ]);
    expect(r.results.map((x) => x.status)).toEqual([Status.NotFound, Status.NotFound]);
    expect(await testEnv.STORE_ENAM.get(`t/1001/o/${Protocol.toHex(o.id)}`)).not.toBeNull();
  });

  it("rejects expired, forged and missing session tokens", async () => {
    const { app } = makeTestApp();
    const claims = {
      tenantId: "1001",
      tenant: "acme",
      subject: "s",
      repository: "acme/app",
      ref: "refs/heads/main",
      build: "b",
      canWrite: true,
    };
    const expired =
      "wbs1." + (await signJson(testEnv.SESSION_SECRET, { ...claims, expiresAt: Date.now() - 1 }));
    const forged =
      "wbs1." +
      (await signJson("another-secret-another-secret-0000", {
        ...claims,
        expiresAt: Date.now() + 60_000,
      }));
    for (const token of [expired, forged, "garbage"])
      expect((await batch(app, token, [])).status).toBe(401);
  });

  it("stops serving a tenant once it is revoked", async () => {
    const { app } = makeTestApp();
    await seedTenant("8008", "soon-revoked");
    const s = await session(app, { repository_owner: "soon-revoked", repository_owner_id: "8008" });
    expect((await batch(app, s.token, [])).status).toBe(200);
    await seedTenant("8008", "soon-revoked", { status: "revoked" });
    expect((await batch(app, s.token, [])).status).toBe(403);
  });

  it("enforces quotas: egress stops everything, storage stops writes", async () => {
    const { app } = makeTestApp();
    const writer = await session(app);
    const o = await object("quota");
    await batch(app, writer.token, [{ op: Op.PutObject, key: o.id, body: o.bytes }]);

    const spender = await session(app, {
      repository_owner: "spender",
      repository_owner_id: "6006",
    });
    expect((await batch(app, spender.token, [])).status).toBe(429);

    const hoarder = await session(app, {
      repository_owner: "hoarder",
      repository_owner_id: "7007",
    });
    const r = await batch(app, hoarder.token, [
      { op: Op.PutObject, key: o.id, body: o.bytes },
      { op: Op.GetObject, key: o.id, body: EMPTY },
    ]);
    expect(r.results.map((x) => x.status)).toEqual([Status.Denied, Status.NotFound]);
  });

  it("answers 503 everywhere when the kill switch is on", async () => {
    const { app } = makeTestApp({ env: { CACHE_DISABLED: "1" } });
    expect((await exchange(app, { kind: "oidc", token: await oidcToken() })).status).toBe(503);
    const live = makeTestApp().app;
    const s = await session(live);
    expect((await batch(app, s.token, [])).status).toBe(503);
  });

  it("rejects malformed batches", async () => {
    const { app } = makeTestApp();
    const { token } = await session(app);
    const response = await app.fetch(
      new Request("http://cache/v1/batch", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
        body: new Uint8Array([1, 2, 3]),
      }),
    );
    expect(response.status).toBe(400);
  });
});
