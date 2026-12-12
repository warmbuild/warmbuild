import type { CiReport } from "@warmbuild/api/ci-report";
import { beforeAll, describe, expect, it } from "@effect/vitest";
import { DefaultBranch } from "../src/github.ts";
import {
  makeTestApp,
  seedTenant,
  seedToken,
  exchange,
  session,
  testEnv,
  type TestApp,
} from "./helpers.ts";

const report = (overrides: Partial<CiReport> = {}): CiReport => ({
  version: 1,
  job: {
    workflow: "iOS",
    job: "app",
    runId: "42",
    runAttempt: 1,
    sha: "abc",
    ref: "refs/pull/7/merge",
    event: "pull_request",
    pr: 7,
    runner: "github-hosted macOS ARM64",
    xcode: "Xcode 26.6",
  },
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_600_000,
  cache: { hits: 10, misses: 2, bytesDown: 1000, bytesUp: 0 },
  builds: [],
  tests: [],
  catalogs: [
    { path: "App/Assets.xcassets", images: 3, svg: 1, pdf: 0, vectorPreserved: 1, bytes: 1234 },
  ],
  cars: [],
  problems: [],
  ...overrides,
});

const post = (app: ReturnType<typeof makeTestApp>["app"], token: string, body: unknown) =>
  app.fetch(
    new Request("http://cache/v1/ci-report", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

describe("CI reports", () => {
  beforeAll(async () => {
    await seedTenant("2001", "reporters");
    await seedToken("2001", "wbt_reporter");
  });

  it("stores a CI job's report under its repository, once per job", async () => {
    const { app } = makeTestApp();
    const s = await session(app, {
      repository_owner_id: "2001",
      repository_owner: "reporters",
      repository: "reporters/app",
      event_name: "pull_request",
      ref: "refs/pull/7/merge",
    });
    expect((await post(app, s.token, report())).status).toBe(204);
    expect((await post(app, s.token, report({ finishedAt: 1_700_000_700_000 }))).status).toBe(204);
    const rows = await testEnv.DB.prepare(
      "SELECT repository, ref, job, pr, wall_ms, data FROM ci_reports WHERE tenant_id = '2001'",
    ).all<Record<string, unknown>>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      repository: "reporters/app",
      ref: "refs/pull/7/merge",
      job: "app",
      pr: 7,
      wall_ms: 700_000,
    });
    expect(JSON.parse(String(rows.results[0]!.data)).catalogs[0].vectorPreserved).toBe(1);
  });

  it("refuses reports from API token sessions, which have no repository", async () => {
    const { app } = makeTestApp();
    const { body } = await exchange(app, { kind: "apiToken", token: "wbt_reporter" });
    expect((await post(app, body.token, report())).status).toBe(400);
  });

  it("stores the test selection and answers with suites that failed or flaked on the default branch", async () => {
    const { app } = makeTestApp();
    const pr = await session(app, {
      repository_owner_id: "2001",
      repository_owner: "reporters",
      repository: "reporters/hints",
      event_name: "pull_request",
      ref: "refs/pull/8/merge",
    });
    const selection = {
      all: false,
      reason: "1 Swift file changed",
      base: "b",
      changed: 1,
      selectedTests: 3,
      totalTests: 30,
      ids: ["AppTests/CartTests"],
      targets: ["AppTests"],
    };
    expect((await post(app, pr.token, report({ selection }))).status).toBe(204);
    const main = await session(app, {
      repository_owner_id: "2001",
      repository_owner: "reporters",
      repository: "reporters/hints",
      event_name: "push",
      ref: "refs/heads/main",
    });
    const cases = [
      { id: "AppTests/PriceTests/testZero()", ms: 5, result: "Failed", runs: 1, failures: 1 },
      { id: "AppTests/CartTests/testAdd()", ms: 5, result: "Passed", runs: 2, failures: 1 },
      { id: "AppTests/CartTests/testSlow()", ms: 900, result: "Passed", runs: 1, failures: 0 },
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
      failed: 1,
      skipped: 0,
      flaky: 1,
      total: 3,
      cases,
    };
    const pushed = report({
      job: { ...report().job, ref: "refs/heads/main", event: "push", pr: null },
      tests: [run],
      merged: [8],
    });
    expect((await post(app, main.token, pushed)).status).toBe(204);
    const hints = await app.fetch(
      new Request("http://cache/v1/test-hints", {
        headers: { authorization: `Bearer ${pr.token}` },
      }),
    );
    expect(await hints.json()).toEqual({
      failing: ["AppTests/PriceTests"],
      flaky: ["AppTests/CartTests"],
    });
    const { body } = await exchange(app, { kind: "apiToken", token: "wbt_reporter" });
    const byToken = await app.fetch(
      new Request("http://cache/v1/test-hints?repository=reporters/hints", {
        headers: { authorization: `Bearer ${body.token}` },
      }),
    );
    const byTokenBody = await byToken.json();
    expect([byToken.status, byTokenBody]).toEqual([
      200,
      { failing: ["AppTests/PriceTests"], flaky: ["AppTests/CartTests"] },
    ]);
    const unnamed = await app.fetch(
      new Request("http://cache/v1/test-hints", {
        headers: { authorization: `Bearer ${body.token}` },
      }),
    );
    expect(unnamed.status).toBe(400);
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

  it("refuses malformed reports and reports without a session", async () => {
    const { app } = makeTestApp();
    const s = await session(app, {
      repository_owner_id: "2001",
      repository_owner: "reporters",
      repository: "reporters/app",
    });
    expect((await post(app, s.token, { ...report(), version: 2 })).status).toBe(400);
    expect(
      (await post(app, s.token, { ...report(), builds: Array.from({ length: 21 }, () => ({})) }))
        .status,
    ).toBe(400);
    expect((await post(app, "nope", report())).status).toBe(401);
  });
});

describe("test results", () => {
  beforeAll(async () => {
    await seedTenant("2002", "cachers");
  });

  const key = (c: string) => c.repeat(64);
  const target = (
    k: string,
    status: "passed" | "failed" | "partial" | "reused",
    name = "AppTests",
  ) => ({
    target: name,
    configuration: "Test Scheme Action",
    key: k,
    status,
    tests: 12,
    durationMs: 61_000,
    from: null,
  });
  const lookup = (app: ReturnType<typeof makeTestApp>["app"], token: string, keys: Array<string>) =>
    app
      .fetch(
        new Request("http://cache/v1/test-results", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ keys }),
        }),
      )
      .then(async (r) => {
        const text = await r.text();
        return {
          status: r.status,
          body: (text ? JSON.parse(text) : {}) as {
            results: Array<{ key: string } & Record<string, unknown>>;
          },
        };
      });

  it("records passed targets; the default branch's count everywhere, a pull request's only on its ref", async () => {
    const { app } = makeTestApp();
    const claims = {
      repository_owner_id: "2002",
      repository_owner: "cachers",
      repository: "cachers/app",
    };
    const main = await session(app, { ...claims, event_name: "push", ref: "refs/heads/main" });
    const pr = await session(app, {
      ...claims,
      event_name: "pull_request",
      ref: "refs/pull/9/merge",
    });
    const other = await session(app, {
      ...claims,
      event_name: "pull_request",
      ref: "refs/pull/10/merge",
    });
    const mainJob = {
      ...report().job,
      runId: "100",
      ref: "refs/heads/main",
      event: "push",
      pr: null,
      sha: "m1",
    };
    const mainReport = report({
      job: mainJob,
      testCache: {
        off: null,
        targets: [
          target(key("a"), "passed"),
          target(key("b"), "failed"),
          target(key("c"), "partial"),
        ],
      },
    });
    expect((await post(app, main.token, mainReport)).status).toBe(204);
    expect(
      (
        await post(
          app,
          pr.token,
          report({ testCache: { off: null, targets: [target(key("d"), "passed", "UITests")] } }),
        )
      ).status,
    ).toBe(204);

    const all = [key("a"), key("b"), key("c"), key("d")];
    const fromPr = await lookup(app, pr.token, all);
    expect(fromPr.status).toBe(200);
    expect(fromPr.body.results.map((r) => r.key).sort((a, b) => a.localeCompare(b))).toEqual([
      key("a"),
      key("d"),
    ]);
    expect(fromPr.body.results.find((r) => r.key === key("a"))).toMatchObject({
      target: "AppTests",
      runId: "42",
      sha: "m1",
      ref: "refs/heads/main",
      tests: 12,
      durationMs: 61_000,
    });
    expect((await lookup(app, other.token, all)).body.results.map((r) => r.key)).toEqual([
      key("a"),
    ]);
    expect((await lookup(app, main.token, all)).body.results.map((r) => r.key)).toEqual([key("a")]);

    // A job that runs a pull request's code under the default branch's ref is not trusted, and
    // what it records never reaches a trusted job on that ref.
    const target_ = await session(app, {
      ...claims,
      event_name: "pull_request_target",
      ref: "refs/heads/main",
    });
    expect(target_.canWrite).toBe(false);
    expect(
      (
        await post(
          app,
          target_.token,
          report({ testCache: { off: null, targets: [target(key("e"), "passed")] } }),
        )
      ).status,
    ).toBe(204);
    expect(
      (await lookup(app, main.token, [...all, key("e")])).body.results.map((r) => r.key),
    ).toEqual([key("a")]);
    expect((await lookup(app, target_.token, [key("e")])).body.results.map((r) => r.key)).toEqual([
      key("e"),
    ]);

    const elsewhere = await session(app, {
      ...claims,
      repository: "cachers/other",
      event_name: "push",
      ref: "refs/heads/main",
    });
    expect((await lookup(app, elsewhere.token, all)).body.results).toEqual([]);
    expect((await lookup(app, main.token, ["not-a-key"])).status).toBe(400);
  });
});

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
    // Not the default branch, another repository, another tenant with the same repository name.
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
