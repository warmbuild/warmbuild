import { Protocol } from "@warmbuild/api";
import { signJson } from "@warmbuild/backend/crypto";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import {
  batch,
  exchange,
  kvKey,
  makeTestApp,
  object,
  oidcToken,
  seedCacheTenants,
  seedTenant,
  session,
  testEnv,
} from "./helpers.ts";

const { Op, Status } = Protocol;
const EMPTY = new Uint8Array(0);

beforeAll(seedCacheTenants);

describe("batch", () => {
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
    const { app } = makeTestApp({ config: { CACHE_DISABLED: "1" } });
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
