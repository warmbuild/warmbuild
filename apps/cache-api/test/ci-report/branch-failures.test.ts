import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import { DefaultBranch } from "../../src/github.ts";
import { exchange, makeTestApp, seedTenant, seedToken, session, type TestApp } from "../helpers.ts";
import { post, report } from "./report-fixtures.ts";

describe("branch failures", () => {
  beforeAll(async () => {
    await seedTenant("2003", "flakers");
    await seedTenant("2004", "neighbours");
  });

  const failing = (id: string, runs = 1, failures = 1) => ({
    id,
    ms: 5,
    result: failures >= runs ? "Failed" : "Passed",
    runs,
    failures,
  });
  const withCases = (runId: string, cases: Array<ReturnType<typeof failing>>) =>
    report({
      job: { ...report().job, runId },
      tests: [
        {
          title: "Test",
          destination: "iPhone",
          startedAt: 0,
          wallMs: 1,
          waitMs: 0,
          afterMs: 0,
          testMs: 1,
          passed: 0,
          failed: 1,
          skipped: 0,
          flaky: 0,
          total: 1,
          cases,
        },
      ],
    });
  const upload = async (app: TestApp, claims: Record<string, unknown>, body: CiReport) => {
    const ci = await session(app, { event_name: "push", ref: "refs/heads/main", ...claims });
    expect((await post(app, ci.token, body)).status).toBe(204);
  };
  const get = async (app: TestApp, token: string, path: string) => {
    const response = await app.fetch(
      new Request(`http://cache${path}`, { headers: { authorization: `Bearer ${token}` } }),
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const flakers = {
    repository_owner_id: "2003",
    repository_owner: "flakers",
    repository: "flakers/app",
  };
  const idsOf = (failures: Array<{ id: string }>) => failures.map((failure) => failure.id);

  it("names the default branch's recent failures of the job's own repository only", async () => {
    const { app } = makeTestApp();
    await upload(
      app,
      { ...flakers, run_id: "501" },
      withCases("501", [failing("AppTests/LayoutTests/testGrid", 2, 1)]),
    );
    await upload(
      app,
      { ...flakers, run_id: "502" },
      withCases("502", [failing("AppTests/CartTests/testAdd")]),
    );
    await upload(
      app,
      { ...flakers, run_id: "503", ref: "refs/heads/feature" },
      withCases("503", [failing("AppTests/FeatureTests/testNew")]),
    );
    await upload(
      app,
      { ...flakers, repository: "flakers/other", run_id: "504" },
      withCases("504", [failing("AppTests/OtherTests/testOther")]),
    );
    await upload(
      app,
      {
        repository_owner_id: "2004",
        repository_owner: "neighbours",
        repository: "flakers/app",
        run_id: "505",
      },
      withCases("505", [failing("AppTests/NeighbourTests/testTheirs")]),
    );
    const pr = await session(app, {
      ...flakers,
      run_id: "506",
      event_name: "pull_request",
      ref: "refs/pull/9/merge",
    });
    // A CI session reads its own repository whatever it names.
    const answer = await get(
      app,
      pr.token,
      "/v1/branch-failures?branch=main&repository=flakers/other",
    );
    expect([answer.status, answer.body.branch]).toEqual([200, "main"]);
    const rows = answer.body.failures.map(
      (failure: { id: string; runId: string; passedOnRetry: boolean }) => [
        failure.id,
        failure.runId,
        failure.passedOnRetry,
      ],
    );
    expect(rows).toEqual([
      ["AppTests/CartTests/testAdd", "502", false],
      ["AppTests/LayoutTests/testGrid", "501", true],
    ]);
  });

  it("answers with nothing when nobody knows the default branch, and prefers GitHub's answer", async () => {
    const { app } = makeTestApp();
    await upload(
      app,
      { ...flakers, run_id: "601" },
      withCases("601", [failing("AppTests/CartTests/testMain")]),
    );
    await upload(
      app,
      { ...flakers, run_id: "602", ref: "refs/heads/trunk" },
      withCases("602", [failing("AppTests/CartTests/testTrunk")]),
    );
    const pr = await session(app, {
      ...flakers,
      run_id: "603",
      event_name: "pull_request",
      ref: "refs/pull/9/merge",
    });
    expect((await get(app, pr.token, "/v1/branch-failures")).body).toEqual({
      branch: null,
      failures: [],
    });
    const trunk = makeTestApp({ overrides: { defaultBranch: DefaultBranch.fixed("trunk") } }).app;
    const ci = await session(trunk, { ...flakers, run_id: "604" });
    const fromGitHub = await get(trunk, ci.token, "/v1/branch-failures?branch=main");
    expect([fromGitHub.body.branch, idsOf(fromGitHub.body.failures)]).toEqual([
      "trunk",
      ["AppTests/CartTests/testTrunk"],
    ]);
  });

  it("serves a token only the repositories it reads, and no other tenant's", async () => {
    const { app } = makeTestApp();
    await upload(
      app,
      { ...flakers, run_id: "701" },
      withCases("701", [failing("AppTests/CartTests/testToken")]),
    );
    await seedToken("2004", "wbt_neighbour");
    const { body } = await exchange(app, { kind: "apiToken", token: "wbt_neighbour" });
    const theirs = await get(
      app,
      body.token,
      "/v1/branch-failures?repository=flakers/app&branch=main",
    );
    expect(idsOf(theirs.body.failures)).not.toContain("AppTests/CartTests/testToken");
    expect((await get(app, body.token, "/v1/branch-failures?branch=main")).status).toBe(400);
  });
});
