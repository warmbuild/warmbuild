import { beforeAll, describe, expect, it } from "vitest";
import { type DashboardUsers, signInDashboardUsers } from "../dashboard-users.ts";
import { makeTestApp, testEnv } from "../helpers.ts";

let as: DashboardUsers;

beforeAll(async () => {
  as = await signInDashboardUsers(makeTestApp());
});

describe("tenants", () => {
  it("shows CI reports per repository with findings, to members only", async () => {
    const report = (build: number, waitMs: number) => ({
      version: 1,
      job: {
        workflow: "iOS",
        job: "app",
        runId: String(100 + build),
        runAttempt: 1,
        sha: "s",
        ref: "refs/heads/main",
        event: "push",
        pr: null,
        runner: "",
        xcode: "Xcode 26.6",
      },
      startedAt: 1_700_000_000_000 + build,
      finishedAt: 1_700_000_600_000 + build,
      cache: null,
      builds: [],
      tests: [
        {
          title: "Test",
          destination: "iPhone 17, iOS Simulator 26.5",
          startedAt: 0,
          wallMs: 200_000,
          waitMs,
          afterMs: 5_000,
          testMs: 100_000,
          passed: 3,
          failed: 0,
          skipped: 0,
          flaky: 0,
          total: 3,
          cases: [],
        },
      ],
      catalogs: [],
      cars: [],
      problems: [],
    });
    for (const [build, wait] of [
      [1, 60_000],
      [2, 70_000],
      [3, 80_000],
    ] as const) {
      await testEnv.DB.prepare(
        "INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, " +
          "started_at, wall_ms, data, created_at) VALUES ('500', 'acme/app', 'refs/heads/main', " +
          "?, 'app', 's', 'push', NULL, ?, 600000, ?, ?)",
      )
        .bind(
          `acme/app/${build}/1`,
          build,
          JSON.stringify(report(build, wait)),
          1_700_000_000_000 + build,
        )
        .run();
    }
    const repos = await as.bob("GET", "/api/tenants/500/repositories");
    expect(repos.body).toEqual([{ repository: "acme/app", reports: 3, lastAt: 1_700_000_000_003 }]);
    const insights = await as.bob("GET", "/api/tenants/500/insights?repository=acme%2Fapp");
    expect(insights.status).toBe(200);
    expect(insights.body.jobs.map((j: { runId: string }) => j.runId)).toEqual([
      "103",
      "102",
      "101",
    ]);
    expect(insights.body.split.waiting).toBe(75_000);
    expect(insights.body.findings[0]).toMatchObject({ kind: "simulator-wait", saveMs: 60_000 });
    expect(insights.body.latest.job.runId).toBe("103");
    expect((await as.eve("GET", "/api/tenants/500/insights?repository=acme%2Fapp")).status).toBe(
      404,
    );
    expect((await as.eve("GET", "/api/tenants/500/repositories")).status).toBe(404);
  });

  it("groups crashes across jobs and serves one crash's full report, to members only", async () => {
    const frames = [
      {
        module: "libsystem_kernel.dylib",
        symbol: "__pthread_kill",
        file: null,
        line: null,
        own: false,
      },
      {
        module: "App.debug.dylib",
        symbol: "CartStore.applyCoupon(_:)",
        file: "CartStore.swift",
        line: 88,
        own: true,
      },
    ];
    const crash = {
      process: "App",
      bundleId: "com.acme.app",
      version: "1 (1)",
      at: 1,
      exception: "EXC_BREAKPOINT (SIGTRAP)",
      reason: "Fatal error: Index out of range",
      thread: "com.apple.main-thread",
      frames,
      test: "AppTests/CartTests/testCoupon",
      signature: "x",
      source: "result bundle",
      symbolication: { status: "full", ms: 10, dsymutil: false, note: "" },
      text: "Thread 0 Crashed:\n0 App.debug.dylib CartStore.applyCoupon(_:) (CartStore.swift:88)",
    };
    const report = (build: number, pr: number | null) => ({
      version: 1,
      job: {
        workflow: "iOS",
        job: "app",
        runId: String(200 + build),
        runAttempt: 1,
        sha: "s",
        ref: pr ? `refs/pull/${pr}/merge` : "refs/heads/main",
        event: "push",
        pr,
        runner: "",
        xcode: "Xcode 26.6",
      },
      startedAt: 1_700_000_000_000 + build,
      finishedAt: 1_700_000_600_000 + build,
      cache: null,
      builds: [],
      tests: [],
      catalogs: [],
      cars: [],
      problems: [],
      crashes: [
        {
          ...crash,
          frames: frames.map((frame) =>
            frame.line ? { ...frame, line: frame.line + build } : frame,
          ),
        },
      ],
    });
    for (const [build, pr] of [
      [1, null],
      [2, 7],
    ] as const) {
      await testEnv.DB.prepare(
        "INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, " +
          "started_at, wall_ms, data, created_at) VALUES ('500', 'acme/crashy', 'r', " +
          "?, 'app', 's', 'push', NULL, ?, 600000, ?, ?)",
      )
        .bind(
          `acme/crashy/${build}/1`,
          build,
          JSON.stringify(report(build, pr)),
          1_700_000_000_000 + build,
        )
        .run();
    }
    const insights = await as.bob("GET", "/api/tenants/500/insights?repository=acme%2Fcrashy");
    expect(insights.status).toBe(200);
    expect(insights.body.crashes).toHaveLength(1);
    expect(insights.body.crashes[0]).toMatchObject({
      process: "App",
      jobs: 2,
      onPullRequests: 1,
      tests: ["AppTests/CartTests/testCoupon"],
    });
    expect(insights.body.crashes[0].occurrences.map((o: { runId: string }) => o.runId)).toEqual([
      "202",
      "201",
    ]);
    expect(insights.body.latest.crashes[0].text).toBeUndefined();
    const id = insights.body.jobs[0].id;
    const one = await as.bob("GET", `/api/tenants/500/ci-reports/${id}/crashes/0`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({
      repository: "acme/crashy",
      index: 0,
      job: { runId: "202" },
      crash: { process: "App" },
    });
    expect(one.body.crash.text).toContain("CartStore.swift:88");
    expect((await as.bob("GET", `/api/tenants/500/ci-reports/${id}/crashes/3`)).status).toBe(404);
    expect((await as.eve("GET", `/api/tenants/500/ci-reports/${id}/crashes/0`)).status).toBe(404);
  });
});
