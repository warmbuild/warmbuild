import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import { exchange, makeTestApp, seedTenant, seedToken, session } from "../helpers.ts";
import { post, report } from "./report-fixtures.ts";

describe("CI reports", () => {
  beforeAll(async () => {
    await seedTenant("2001", "reporters");
    await seedToken("2001", "wbt_reporter");
  });

  it("serves repositories, insights, one report and test stats to a token, and only its own repository to CI", async () => {
    const { app } = makeTestApp();
    const ci = await session(app, {
      repository_owner_id: "2001",
      repository_owner: "reporters",
      repository: "reporters/read",
      event_name: "push",
      ref: "refs/heads/main",
    });
    const cases = [
      { id: "AppTests/CartTests/testSlow()", ms: 900, result: "Passed", runs: 1, failures: 0 },
      { id: "AppTests/CartTests/testFlaky()", ms: 20, result: "Passed", runs: 2, failures: 1 },
    ];
    const run = {
      title: "Test",
      destination: "iPhone",
      startedAt: 0,
      wallMs: 1,
      waitMs: 0,
      afterMs: 0,
      testMs: 1,
      passed: 2,
      failed: 0,
      skipped: 0,
      flaky: 1,
      total: 2,
      cases,
    };
    const target = {
      name: "App",
      tasks: 3,
      taskMs: 4000,
      compileMs: 3000,
      cacheHits: 5,
      cacheMisses: 1,
    };
    const build = {
      title: "Build",
      startedAt: 0,
      wallMs: 5000,
      status: "complete",
      categories: {},
      rules: [],
      targets: [target],
      slowTasks: [],
      cacheHits: 5,
      cacheMisses: 1,
    };
    const pushed = report({
      job: { ...report().job, runId: "77", ref: "refs/heads/main", event: "push", pr: null },
      tests: [run],
      builds: [build] as unknown as CiReport["builds"],
    });
    expect((await post(app, ci.token, pushed)).status).toBe(204);
    const { body } = await exchange(app, { kind: "apiToken", token: "wbt_reporter" });
    const get = async (path: string, token = body.token) => {
      const r = await app.fetch(
        new Request(`http://cache${path}`, { headers: { authorization: `Bearer ${token}` } }),
      );
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : null) as any };
    };

    const repos = await get("/v1/repositories");
    expect(repos.body.map((r: { repository: string }) => r.repository)).toContain("reporters/read");
    expect(
      (await get("/v1/repositories", ci.token)).body.map(
        (r: { repository: string }) => r.repository,
      ),
    ).toEqual(["reporters/read"]);

    const insights = await get("/v1/insights?repository=reporters/read&limit=5");
    expect(insights.status).toBe(200);
    expect(insights.body.jobs).toHaveLength(1);
    expect(insights.body.latest.builds[0].targets[0]).toMatchObject({
      name: "App",
      cacheHits: 5,
      cacheMisses: 1,
    });
    expect((await get("/v1/insights")).status).toBe(400);

    const id = insights.body.jobs[0].id;
    const one = await get(`/v1/ci-reports/${id}`);
    expect([one.status, one.body.repository, one.body.report.job.runId]).toEqual([
      200,
      "reporters/read",
      "42",
    ]);
    const other = await session(app, {
      repository_owner_id: "2001",
      repository_owner: "reporters",
      repository: "reporters/else",
      event_name: "push",
      ref: "refs/heads/main",
    });
    expect((await get(`/v1/ci-reports/${id}`, other.token)).status).toBe(404);
    expect((await get("/v1/ci-reports/999999")).status).toBe(404);

    const slow = await get("/v1/tests?repository=reporters/read&kind=slow&limit=1");
    expect(slow.body.map((t: { id: string }) => t.id)).toEqual(["AppTests/CartTests/testSlow()"]);
    const flaky = await get("/v1/tests?repository=reporters/read&kind=flaky");
    expect(flaky.body).toEqual([
      expect.objectContaining({
        id: "AppTests/CartTests/testFlaky()",
        flakyJobs: 1,
        failedJobs: 0,
        runs: 2,
        failures: 1,
        lastPr: null,
      }),
    ]);
    expect((await get("/v1/tests?repository=reporters/read&kind=weird")).status).toBe(400);
  });
});
