import { beforeAll, describe, expect, it } from "@effect/vitest";
import { exchange, makeTestApp, seedTenant, seedToken, session, type TestApp } from "../helpers.ts";
import { post, report } from "./report-fixtures.ts";

const OWNER = { id: "2005", login: "owners", token: "wbt_owner" };
const STRANGER = { id: "2006", login: "strangers", token: "wbt_stranger" };
// Both tenants name a repository alike: only the tenant may tell their data apart.
const REPOSITORY = "owners/app";
const PASSED_KEY = "d".repeat(64);

const flakyRun = {
  title: "Test",
  destination: "iPhone",
  startedAt: 0,
  wallMs: 1,
  waitMs: 0,
  afterMs: 0,
  testMs: 1,
  passed: 1,
  failed: 0,
  skipped: 0,
  flaky: 1,
  total: 1,
  cases: [
    { id: "AppTests/CartTests/testFlaky()", ms: 900, result: "Passed", runs: 2, failures: 1 },
  ],
};

const passedTarget = {
  target: "AppTests",
  configuration: "Test Scheme Action",
  key: PASSED_KEY,
  status: "passed" as const,
  tests: 1,
  durationMs: 1000,
  from: null,
};

const ciSession = (app: TestApp, tenant: typeof OWNER) =>
  session(app, {
    repository_owner_id: tenant.id,
    repository_owner: tenant.login,
    repository: REPOSITORY,
    event_name: "push",
    ref: "refs/heads/main",
  });

const ownersReport = () =>
  report({
    job: { ...report().job, runId: "600", ref: "refs/heads/main", event: "push", pr: null },
    tests: [flakyRun],
    testCache: { off: null, targets: [passedTarget] },
  });

const tokenFor = async (app: TestApp, tenant: typeof OWNER) => {
  const { body } = await exchange(app, { kind: "apiToken", token: tenant.token });
  return body.token;
};

const answerOf = async (response: Response) => {
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

const get = (app: TestApp, token: string, path: string) =>
  app
    .fetch(new Request(`http://cache${path}`, { headers: { authorization: `Bearer ${token}` } }))
    .then(answerOf);

const lookUpPassed = (app: TestApp, token: string, keys: Array<string>) =>
  app
    .fetch(
      new Request("http://cache/v1/test-results", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ keys }),
      }),
    )
    .then(answerOf);

describe("test insights across tenants", () => {
  beforeAll(async () => {
    await seedTenant(OWNER.id, OWNER.login);
    await seedTenant(STRANGER.id, STRANGER.login);
    await seedToken(OWNER.id, OWNER.token);
    await seedToken(STRANGER.id, STRANGER.token);
  });

  it("serves a tenant's tests, insights, reports and passed targets to that tenant only", async () => {
    const { app } = makeTestApp();
    const ownerCi = await ciSession(app, OWNER);
    expect((await post(app, ownerCi.token, ownersReport())).status).toBe(204);
    const owner = await tokenFor(app, OWNER);
    const stranger = await tokenFor(app, STRANGER);
    const strangerCi = await ciSession(app, STRANGER);

    const flaky = `/v1/tests?repository=${REPOSITORY}&kind=flaky`;
    expect((await get(app, owner, flaky)).body).toHaveLength(1);
    expect((await get(app, stranger, flaky)).body).toEqual([]);
    expect((await get(app, strangerCi.token, flaky)).body).toEqual([]);

    const insights = `/v1/insights?repository=${REPOSITORY}&limit=5`;
    const ownerInsights = await get(app, owner, insights);
    expect(ownerInsights.body.jobs).toHaveLength(1);
    const strangerInsights = (await get(app, stranger, insights)).body;
    expect([strangerInsights.jobs, strangerInsights.latest]).toEqual([[], null]);

    const reportPath = `/v1/ci-reports/${ownerInsights.body.jobs[0].id}`;
    expect((await get(app, owner, reportPath)).status).toBe(200);
    expect((await get(app, stranger, reportPath)).status).toBe(404);

    const passed = await lookUpPassed(app, ownerCi.token, [PASSED_KEY]);
    expect(passed.body.results).toHaveLength(1);
    const elsewhere = await lookUpPassed(app, strangerCi.token, [PASSED_KEY]);
    expect(elsewhere.body.results).toEqual([]);
  });
});
