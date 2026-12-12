import { Protocol } from "@warmbuild/api";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import {
  batch,
  kvKey,
  makeTestApp,
  seedTenant,
  session,
  testEnv,
  type TestApp,
} from "./helpers.ts";

const { Op } = Protocol;
const EMPTY = new Uint8Array(0);
const TENANT = "8008";

// The milestone is written after the response (waitUntil), so wait for it.
const milestones = async (expected: number) => {
  for (let i = 0; i < 50; i++) {
    const { results } = await testEnv.DB.prepare(
      "SELECT name FROM tenant_milestones WHERE tenant_id = ? ORDER BY name",
    )
      .bind(TENANT)
      .all<{ name: string }>();
    if (results.length >= expected) return results.map((r) => r.name);
    await new Promise((r) => setTimeout(r, 20));
  }
  return [];
};

const report = (app: TestApp, token: string, hits: number, misses: number) =>
  app.fetch(
    new Request("http://cache/v1/report", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        hits,
        misses,
        durationMs: 1000,
        remoteReads: 0,
        remoteWrites: 0,
        bytesDown: 0,
        bytesUp: 0,
      }),
    }),
  );

const claims = {
  repository: "initech/app",
  repository_owner: "initech",
  repository_owner_id: TENANT,
};

beforeAll(async () => {
  await seedTenant(TENANT, "initech");
});

describe("activation milestones", () => {
  it("records a tenant's first CI session, write, hit and warm pull-request build, once each", async () => {
    const { app } = makeTestApp();
    const main = await session(app, claims);
    expect(await milestones(1)).toEqual(["first_ci_session"]);

    const key = await kvKey("action-x");
    await batch(app, main.token, [{ op: Op.PutKv, key, body: Protocol.encodeKv(new Map()) }]);
    expect(await milestones(2)).toEqual(["first_ci_session", "first_write"]);
    await batch(app, main.token, [{ op: Op.GetKv, key, body: EMPTY }]);
    expect(await milestones(3)).toEqual(["first_ci_session", "first_hit", "first_write"]);

    // A cold pull-request build is not warm; the main branch never counts.
    const pr = await session(app, {
      ...claims,
      ref: "refs/pull/7/merge",
      event_name: "pull_request",
    });
    expect((await report(app, pr.token, 10, 90)).status).toBe(204);
    expect((await report(app, main.token, 90, 10)).status).toBe(204);
    await new Promise((r) => setTimeout(r, 100));
    expect(await milestones(3)).not.toContain("first_warm_pr");
    expect((await report(app, pr.token, 60, 40)).status).toBe(204);
    expect(await milestones(4)).toContain("first_warm_pr");

    const first = await testEnv.DB.prepare(
      "SELECT at FROM tenant_milestones WHERE tenant_id = ? AND name = 'first_hit'",
    )
      .bind(TENANT)
      .first<{ at: number }>();
    // A new isolate tries again; D1 keeps the first time.
    const again = makeTestApp().app;
    const s = await session(again, claims);
    await batch(again, s.token, [{ op: Op.GetKv, key, body: EMPTY }]);
    await new Promise((r) => setTimeout(r, 100));
    expect(
      await testEnv.DB.prepare(
        "SELECT at FROM tenant_milestones WHERE tenant_id = ? AND name = 'first_hit'",
      )
        .bind(TENANT)
        .first(),
    ).toEqual(first);
  });
});
