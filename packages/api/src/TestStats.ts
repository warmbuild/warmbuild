import { Schema } from "effect";
import type { CiReport } from "./CiReport.ts";
import { median } from "./Findings.ts";

export const TestKinds = ["slow", "flaky", "failing"] as const;
export type TestKind = (typeof TestKinds)[number];

// One test over a repository's recent jobs. Reports keep only each run's slowest, failed and flaky
// tests, so `jobs` counts the jobs where it was one of those, not every job that ran it.
export const TestStat = Schema.Struct({
  id: Schema.String,
  jobs: Schema.Number,
  runs: Schema.Number,
  failures: Schema.Number,
  // Jobs where it failed and then passed on a retry.
  flakyJobs: Schema.Number,
  // Jobs where it failed every run.
  failedJobs: Schema.Number,
  medianMs: Schema.Number,
  maxMs: Schema.Number,
  // The newest job it appeared in: when, its result, and the pull request if there was one.
  lastAt: Schema.Number,
  lastResult: Schema.String,
  lastPr: Schema.NullOr(Schema.Number),
});
export type TestStat = typeof TestStat.Type;

export const testStats = (
  rows: ReadonlyArray<{ readonly createdAt: number; readonly report: CiReport }>,
  kind: TestKind,
  limit: number,
): Array<TestStat> => {
  const byId = new Map<string, { durations: Array<number>; stat: Omit<TestStat, "medianMs" | "maxMs"> }>();
  // Oldest first, so the last job seen is the newest.
  for (const { createdAt, report } of [...rows].sort((a, b) => a.createdAt - b.createdAt)) {
    const seen = new Set<string>();
    for (const run of report.tests) {
      for (const c of run.cases) {
        const e = byId.get(c.id) ?? {
          durations: [],
          stat: { id: c.id, jobs: 0, runs: 0, failures: 0, flakyJobs: 0, failedJobs: 0, lastAt: 0, lastResult: "", lastPr: null },
        };
        const flaky = c.failures > 0 && c.failures < c.runs;
        const failed = c.runs > 0 && c.failures >= c.runs;
        e.durations.push(c.ms);
        e.stat = {
          ...e.stat,
          jobs: e.stat.jobs + (seen.has(c.id) ? 0 : 1),
          runs: e.stat.runs + c.runs,
          failures: e.stat.failures + c.failures,
          flakyJobs: e.stat.flakyJobs + (flaky ? 1 : 0),
          failedJobs: e.stat.failedJobs + (failed ? 1 : 0),
          lastAt: createdAt,
          lastResult: c.result,
          lastPr: report.job.pr,
        };
        seen.add(c.id);
        byId.set(c.id, e);
      }
    }
  }
  const all = [...byId.values()].map(({ durations, stat }) => ({ ...stat, medianMs: Math.round(median(durations)), maxMs: Math.round(Math.max(...durations)) }));
  const chosen =
    kind === "slow"
      ? all.sort((a, b) => b.medianMs - a.medianMs)
      : kind === "flaky"
        ? all.filter((t) => t.flakyJobs > 0).sort((a, b) => b.flakyJobs - a.flakyJobs || b.lastAt - a.lastAt)
        : all.filter((t) => t.failedJobs > 0).sort((a, b) => b.failedJobs - a.failedJobs || b.lastAt - a.lastAt);
  return chosen.slice(0, limit);
};
