import type { StoredCiReport } from "@warmbuild/api";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import type { JobRow } from "@warmbuild/api/web-api/insights";
import { describe, expect, it } from "vitest";
import { builds, reportView, targetHistory } from "../../src/analytics/analytics.ts";
import { formatBuilds, formatTargetHistory } from "../../src/analytics/jobs-text.ts";
import { formatReport } from "../../src/analytics/report-text.ts";

const category = (wallMs: number) => ({ tasks: 1, taskMs: wallMs, wallMs, soleMs: 0, shareMs: 0 });
const target = (name: string, compileMs: number, cacheHits: number, cacheMisses: number) => ({
  name,
  tasks: 3,
  taskMs: compileMs + 10,
  compileMs,
  cacheHits,
  cacheMisses,
});

const stored = (
  id: number,
  createdAt: number,
  job: Partial<CiReport["job"]>,
  targets: Array<ReturnType<typeof target>>,
): StoredCiReport => ({
  id,
  repository: "acme/app",
  createdAt,
  report: {
    version: 1,
    job: {
      workflow: "iOS",
      job: "app",
      runId: String(id),
      runAttempt: 1,
      sha: `sha${id}`,
      ref: "refs/heads/main",
      event: "push",
      pr: null,
      runner: "macos-26 arm64",
      xcode: "27.2",
      ...job,
    },
    startedAt: createdAt,
    finishedAt: createdAt + 300_000,
    cache: { hits: 90, misses: 10, bytesDown: 5e6, bytesUp: 0 },
    builds: [
      {
        title: "Build App",
        startedAt: createdAt,
        wallMs: 200_000,
        status: "succeeded",
        categories: { compile: category(120_000), link: category(20_000) },
        rules: [],
        targets,
        slowTasks: [{ rule: "SwiftCompile", target: "App", item: "Big.swift", ms: 30_000 }],
        cacheHits: 90,
        cacheMisses: 10,
      },
    ],
    tests: [
      {
        title: "AppTests",
        destination: "iPhone 18 Pro",
        startedAt: createdAt,
        wallMs: 60_000,
        waitMs: 0,
        afterMs: 0,
        testMs: 50_000,
        passed: 2,
        failed: 0,
        skipped: 0,
        flaky: 0,
        total: 2,
        cases: [
          { id: "AppTests/Slow/testA()", ms: 9000, result: "passed", runs: 1, failures: 0 },
          { id: "AppTests/Fast/testB()", ms: 10, result: "passed", runs: 1, failures: 0 },
        ],
      },
    ],
    catalogs: [],
    cars: [],
    problems: [],
  } as unknown as CiReport,
});

const job = (id: number, ref: string): JobRow => ({
  id,
  createdAt: 1_800_000_000_000 - id,
  workflow: "iOS",
  job: "app",
  runId: String(id),
  runAttempt: 1,
  ref,
  sha: "abc",
  event: "push",
  pr: null,
  wallMs: 300_000,
  split: { compile: 120_000 },
  cacheHits: 97,
  cacheMisses: 3,
  passed: 10,
  failed: 0,
  flaky: 1,
});

describe("analytics views", () => {
  it("filters jobs by branch name or ref and prints one row each", () => {
    const jobs = [
      job(3, "refs/heads/main"),
      job(2, "refs/pull/7/merge"),
      job(1, "refs/heads/main"),
    ];
    expect(builds(jobs, { branch: "main", limit: 10 }).map((j) => j.id)).toEqual([3, 1]);
    expect(builds(jobs, { branch: "refs/heads/main", limit: 1 }).map((j) => j.id)).toEqual([3]);
    const text = formatBuilds("acme/app", builds(jobs, { limit: 10 })).join("\n");
    expect(text).toContain("PR #7");
    expect(text).toMatch(/97\s+3\s+97%/);
    expect(formatBuilds("acme/app", [])).toEqual(["acme/app: no CI reports yet"]);
  });

  it("condenses one report: targets by compile time with their hits and misses", () => {
    const s = stored(5, 1_800_000_000_000, {}, [
      target("Small", 1000, 5, 0),
      target("App", 90_000, 10, 40),
    ]);
    const v = reportView(s);
    expect(v.targets.map((t) => t.name)).toEqual(["App", "Small"]);
    expect(v.categories).toEqual({ compile: 120_000, link: 20_000 });
    expect(v.slowTests[0]!.id).toBe("AppTests/Slow/testA()");
    const text = formatReport(s).join("\n");
    expect(text).toContain("Xcode 27.2");
    expect(text).toMatch(/App\s+1 min 30 s\s+10\s+40\s+20%/);
    expect(text).toContain("Build time: compile 2 min 0 s, link 20 s");
  });

  it("says what differed between the newest job and the last one without misses in a target", () => {
    const reports = [
      stored(1, 1000, {}, [target("App", 1, 50, 0)]),
      stored(2, 2000, { xcode: "27.3", ref: "refs/heads/feature" }, [target("App", 1, 5, 45)]),
      stored(3, 1500, {}, [target("Other", 1, 5, 0)]),
    ];
    const h = targetHistory("App", reports);
    expect(h.jobs.map((j) => j.id)).toEqual([2, 1]);
    expect(h.lastFullHit).toBe(1);
    expect(h.changed.map((c) => c.field)).toEqual(["xcode", "ref", "sha"]);
    expect(formatTargetHistory(h, "acme/app").join("\n")).toContain("xcode 27.2 → 27.3");
    expect(targetHistory("Missing", reports).jobs).toEqual([]);
    expect(formatTargetHistory(targetHistory("Missing", reports), "acme/app")[0]).toContain(
      "no recent job reports the target Missing",
    );
  });
});
