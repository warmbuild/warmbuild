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

type TestCase = CiReport["tests"][number]["cases"][number];

// passedJobs stays out of TestStat, so CLIs that decode the API's answer keep working.
interface TestTally {
  durations: Array<number>;
  passedJobs: number;
  stat: Omit<TestStat, "medianMs" | "maxMs">;
}

interface CaseJob {
  readonly createdAt: number;
  readonly pr: number | null;
  readonly firstInJob: boolean;
}

const emptyTally = (id: string): TestTally => ({
  durations: [],
  passedJobs: 0,
  stat: {
    id,
    jobs: 0,
    runs: 0,
    failures: 0,
    flakyJobs: 0,
    failedJobs: 0,
    lastAt: 0,
    lastResult: "",
    lastPr: null,
  },
});

const addCase = (tally: TestTally, testCase: TestCase, job: CaseJob) => {
  const flaky = testCase.failures > 0 && testCase.failures < testCase.runs;
  const failed = testCase.runs > 0 && testCase.failures >= testCase.runs;
  const passed = testCase.failures === 0 && testCase.result === "Passed";
  tally.durations.push(testCase.ms);
  if (passed) tally.passedJobs++;
  const { stat } = tally;
  tally.stat = {
    ...stat,
    jobs: stat.jobs + (job.firstInJob ? 1 : 0),
    runs: stat.runs + testCase.runs,
    failures: stat.failures + testCase.failures,
    flakyJobs: stat.flakyJobs + (flaky ? 1 : 0),
    failedJobs: stat.failedJobs + (failed ? 1 : 0),
    lastAt: job.createdAt,
    lastResult: testCase.result,
    lastPr: job.pr,
  };
};

const tallyReport = (byId: Map<string, TestTally>, createdAt: number, report: CiReport) => {
  const seen = new Set<string>();
  const cases = report.tests.flatMap((run) => run.cases);
  for (const testCase of cases) {
    const tally = byId.get(testCase.id) ?? emptyTally(testCase.id);
    const firstInJob = !seen.has(testCase.id);
    addCase(tally, testCase, { createdAt, pr: report.job.pr, firstInJob });
    seen.add(testCase.id);
    byId.set(testCase.id, tally);
  }
};

const finishedStat = ({ durations, passedJobs, stat }: TestTally) => ({
  stat: {
    ...stat,
    medianMs: Math.round(median(durations)),
    maxMs: Math.round(Math.max(...durations)),
  },
  passedJobs,
});

export const testStats = (
  rows: ReadonlyArray<{ readonly createdAt: number; readonly report: CiReport }>,
  kind: TestKind,
  limit: number,
): Array<TestStat> => {
  const byId = new Map<string, TestTally>();
  const oldestFirst = [...rows].sort((a, b) => a.createdAt - b.createdAt);
  for (const { createdAt, report } of oldestFirst) tallyReport(byId, createdAt, report);
  const all = [...byId.values()].map(finishedStat);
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
