import { Schema } from "effect";
import type { CiReport } from "./ci-report/ci-report.ts";
import { median } from "./report-figures.ts";

export const TestKinds = ["slow", "flaky", "failing"] as const;
export type TestKind = (typeof TestKinds)[number];

export const TestStat = Schema.Struct({
  id: Schema.String,
  jobs: Schema.Number,
  runs: Schema.Number,
  failures: Schema.Number,
  flakyJobs: Schema.Number,
  failedJobs: Schema.Number,
  medianMs: Schema.Number,
  maxMs: Schema.Number,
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
  // passedJobs stays out of TestStat, so CLIs that decode the API's answer keep working.
  const byId = new Map<
    string,
    { durations: Array<number>; passedJobs: number; stat: Omit<TestStat, "medianMs" | "maxMs"> }
  >();
  for (const { createdAt, report } of [...rows].sort((a, b) => a.createdAt - b.createdAt)) {
    const seen = new Set<string>();
    for (const run of report.tests) {
      for (const c of run.cases) {
        const e = byId.get(c.id) ?? {
          durations: [],
          passedJobs: 0,
          stat: {
            id: c.id,
            jobs: 0,
            runs: 0,
            failures: 0,
            flakyJobs: 0,
            failedJobs: 0,
            lastAt: 0,
            lastResult: "",
            lastPr: null,
          },
        };
        const flaky = c.failures > 0 && c.failures < c.runs;
        const failed = c.runs > 0 && c.failures >= c.runs;
        e.durations.push(c.ms);
        if (c.failures === 0 && c.result === "Passed") e.passedJobs++;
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
  const all = [...byId.values()].map(({ durations, passedJobs, stat }) => ({
    stat: {
      ...stat,
      medianMs: Math.round(median(durations)),
      maxMs: Math.round(Math.max(...durations)),
    },
    passedJobs,
  }));
  return chooseTests(all, kind).slice(0, limit);
};

const isFlaky = ({ stat, passedJobs }: { readonly stat: TestStat; readonly passedJobs: number }) =>
  stat.flakyJobs > 0 || (stat.failedJobs > 0 && passedJobs > 0);

const chooseTests = (
  all: ReadonlyArray<{ readonly stat: TestStat; readonly passedJobs: number }>,
  kind: TestKind,
) => {
  if (kind === "slow") return all.map((t) => t.stat).sort((a, b) => b.medianMs - a.medianMs);
  if (kind === "flaky") {
    const unstable = (t: TestStat) => t.flakyJobs + t.failedJobs;
    return all
      .filter(isFlaky)
      .map((t) => t.stat)
      .sort((a, b) => unstable(b) - unstable(a) || b.lastAt - a.lastAt);
  }
  return all
    .map((t) => t.stat)
    .filter((t) => t.failedJobs > 0)
    .sort((a, b) => b.failedJobs - a.failedJobs || b.lastAt - a.lastAt);
};
