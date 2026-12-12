import { describe, expect, it } from "@effect/vitest";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { markdown } from "../src/report-summary.ts";

const MINUTE = 60_000;

const build = (hits: number, misses: number): CiReport["builds"][number] => ({
  title: "Build App",
  startedAt: 0,
  wallMs: MINUTE,
  status: "succeeded",
  categories: {},
  rules: [],
  targets: [],
  slowTasks: [],
  cacheHits: hits,
  cacheMisses: misses,
});

const report = (minutes: number, hits: number, misses: number): CiReport => ({
  version: 1,
  job: {
    workflow: "CI",
    job: "build",
    runId: "1",
    runAttempt: 1,
    sha: "abc",
    ref: "refs/pull/7/merge",
    event: "pull_request",
    pr: 7,
    runner: "macos-26",
    xcode: "Xcode 26.1",
  },
  startedAt: 0,
  finishedAt: minutes * MINUTE,
  cache: null,
  builds: [build(hits, misses)],
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
});

const earlier = (minutes: number, hits: number) => ({
  workflow: "CI",
  job: "build",
  wallMs: minutes * MINUTE,
  cacheHits: hits,
  cacheMisses: 100,
});

const summaryOf = (current: CiReport, jobs: ReadonlyArray<ReturnType<typeof earlier>> | null) =>
  markdown(current, [], { typecheckBaselines: null, earlierJobs: jobs });

describe("before → after in the job summary", () => {
  it("leads with the time against the cold runs of the same job", () => {
    const text = summaryOf(report(3 + 41 / 60, 900, 10), [earlier(7 + 58 / 60, 0)]);
    expect(text.startsWith("### Before → after")).toBe(true);
    expect(text).toContain("**7:58 → 3:41, 2.2× faster**, against the one earlier run of this job");
  });

  it("says plainly when there is no before yet", () => {
    expect(summaryOf(report(4, 900, 10), [])).toContain("No before yet");
    expect(summaryOf(report(4, 900, 10), null)).toContain("Earlier runs were not read");
  });

  it("calls a run without hits a before run", () => {
    expect(summaryOf(report(8, 0, 900), [])).toContain('this is a "before" run');
  });
});
