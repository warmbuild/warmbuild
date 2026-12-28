import { Array as Arr } from "effect";
import type { CiReport } from "./ci-report/ci-report.ts";

const MAX_MISSES = 50;
const MAX_HINTS = 200;
const MAX_BASELINES = 5;

const median = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export interface SelectionMiss {
  readonly test: string;
  readonly sha: string;
  readonly runId: string;
  readonly at: number;
  readonly pr: number;
}

export interface SelectionSummary {
  readonly jobs: number;
  readonly ranAll: number;
  readonly medianShare: number;
  readonly medianSelected: number;
  readonly medianTotal: number;
  readonly savedMsPerJob: number;
  readonly savedMs: number;
  readonly checkedFailures: number;
  readonly misses: ReadonlyArray<SelectionMiss>;
}

type Selection = NonNullable<CiReport["selection"]>;

interface ReportRow {
  readonly createdAt: number;
  readonly report: CiReport;
}

const testMs = (report: CiReport) => report.tests.reduce((sum, run) => sum + run.testMs, 0);
const failedIds = (report: CiReport) =>
  new Set(
    report.tests
      .flatMap((run) => run.cases)
      .filter((testCase) => testCase.result === "Failed")
      .map((testCase) => testCase.id),
  );

export const selects = (selection: Selection, test: string) =>
  selection.all ||
  selection.ids.some((id) => test === id || test.startsWith(`${id}/`)) ||
  !selection.targets.includes(test.slice(0, test.indexOf("/")));

const isFlaky = (reports: ReadonlyArray<CiReport>, test: string) =>
  reports.some((report) =>
    report.tests.some((run) =>
      run.cases.some(
        (testCase) => testCase.id === test && testCase.failures > 0 && testCase.result === "Passed",
      ),
    ),
  );

const selectionShare = (selection: Selection) =>
  selection.totalTests > 0 ? selection.selectedTests / selection.totalTests : 1;

const ranEveryTest = (report: CiReport) => !report.selection || report.selection.all;

const fullRunMs = (reports: ReadonlyArray<ReportRow>) => {
  const durations = reports
    .filter((row) => ranEveryTest(row.report))
    .map((row) => testMs(row.report))
    .filter((ms) => ms > 0);
  return median(durations);
};

const firstSelectionByPr = (selecting: ReadonlyArray<ReportRow>) => {
  const byPr = new Map<number, Selection>();
  for (const { report } of selecting) {
    const pr = report.job.pr!;
    if (!byPr.has(pr)) byPr.set(pr, report.selection!);
  }
  return byPr;
};

interface JobHistory {
  readonly failed: ReadonlySet<string>;
  readonly pending: ReadonlyArray<number>;
}

interface MissSearch {
  readonly all: ReadonlyArray<CiReport>;
  readonly byPr: ReadonlyMap<number, Selection>;
  readonly lastByJob: Map<string, JobHistory>;
  readonly misses: Array<SelectionMiss>;
  checked: number;
}

interface FailureCheck {
  readonly row: ReportRow;
  readonly before: JobHistory;
  readonly failed: ReadonlySet<string>;
  readonly merged: ReadonlyArray<number>;
}

const recordNewFailures = (search: MissSearch, check: FailureCheck) => {
  const { createdAt, report } = check.row;
  const newFailures = [...check.failed].filter(
    (test) => !check.before.failed.has(test) && !isFlaky(search.all, test),
  );
  for (const test of newFailures) {
    search.checked++;
    const skippedBy = check.merged.filter((pr) => {
      const selection = search.byPr.get(pr);
      return selection !== undefined && !selects(selection, test);
    });
    const misses = skippedBy.map((pr) => ({
      test,
      sha: report.job.sha,
      runId: report.job.runId,
      at: createdAt,
      pr,
    }));
    search.misses.push(...misses);
  }
};

const checkMainJob = (search: MissSearch, row: ReportRow) => {
  const { report } = row;
  const key = `${report.job.workflow}\0${report.job.job}`;
  const before = search.lastByJob.get(key);
  const merged = [...(before?.pending ?? []), ...(report.merged ?? [])];
  if (report.tests.length === 0) {
    // A cancelled or build-only job: its merges belong to the next job that ran the tests.
    search.lastByJob.set(key, { failed: before?.failed ?? new Set(), pending: merged });
    return;
  }
  const failed = failedIds(report);
  // The oldest job read has nothing to compare with: its failures may be older than the window.
  if (before) recordNewFailures(search, { row, before, failed, merged });
  search.lastByJob.set(key, { failed, pending: [] });
};

const findMisses = (reports: ReadonlyArray<ReportRow>, byPr: ReadonlyMap<number, Selection>) => {
  const search: MissSearch = {
    all: reports.map((row) => row.report),
    byPr,
    lastByJob: new Map(),
    misses: [],
    checked: 0,
  };
  const mainJobsOldestFirst = reports
    .filter((row) => row.report.job.event === "push" && ranEveryTest(row.report))
    .reverse();
  for (const row of mainJobsOldestFirst) checkMainJob(search, row);
  return search;
};

export const selectionSummary = (reports: ReadonlyArray<ReportRow>): SelectionSummary | null => {
  const selecting = reports.filter((row) => row.report.selection && row.report.job.pr !== null);
  if (selecting.length === 0) return null;
  const selections = selecting.map((row) => row.report.selection!);
  const partial = selections.filter((selection) => !selection.all);
  const fullMs = fullRunMs(reports);
  const saved = partial.map((selection) => fullMs * (1 - selectionShare(selection)));
  const { checked, misses } = findMisses(reports, firstSelectionByPr(selecting));
  return {
    jobs: selecting.length,
    ranAll: selecting.length - partial.length,
    medianShare: median(selections.map(selectionShare)),
    medianSelected: median(selections.map((selection) => selection.selectedTests)),
    medianTotal: median(selections.map((selection) => selection.totalTests)),
    savedMsPerJob: Math.round(median(saved.length ? saved : [0])),
    savedMs: Math.round(saved.reduce((sum, ms) => sum + ms, 0)),
    checkedFailures: checked,
    misses: misses.reverse().slice(0, MAX_MISSES),
  };
};

const suiteOf = (id: string) => id.split("/").slice(0, 2).join("/");

export const testHints = (
  reports: ReadonlyArray<CiReport>,
  jobs = 10,
): { readonly failing: Array<string>; readonly flaky: Array<string> } => {
  const failing = new Set<string>();
  const flaky = new Set<string>();
  const recentMainJobs = reports.filter((report) => report.job.event === "push").slice(0, jobs);
  const cases = recentMainJobs.flatMap((report) => report.tests.flatMap((run) => run.cases));
  for (const testCase of cases) {
    if (testCase.result === "Failed") failing.add(suiteOf(testCase.id));
    else if (testCase.failures > 0) flaky.add(suiteOf(testCase.id));
  }
  return {
    failing: [...failing].sort().slice(0, MAX_HINTS),
    flaky: [...flaky].sort().slice(0, MAX_HINTS),
  };
};

const jobKey = (report: CiReport) => `${report.job.workflow}/${report.job.job}`;

const ranTests = (report: CiReport) => report.tests.some((run) => run.passed + run.failed > 0);

const failedATest = (report: CiReport) => report.tests.some((run) => run.failed > 0);

// A push is a merge commit sha. It passed when each of its jobs, at the job's latest attempt,
// that reached the tests failed none, and at least one job reached them.
const passed = (jobs: ReadonlyArray<CiReport>) => {
  const reached = jobs.filter(ranTests);
  return reached.length > 0 && !reached.some(failedATest);
};

// `reports` are one pull request's jobs, newest first. Returns the merge commits of its passing
// pushes, newest first: the baselines an incremental selection may compare with.
export const passingPushes = (
  reports: ReadonlyArray<CiReport>,
  limit = MAX_BASELINES,
): Array<string> => {
  const latestPerJob = new Map<string, CiReport>();
  for (const report of reports) {
    const key = `${report.job.sha}/${jobKey(report)}`;
    if (!latestPerJob.has(key)) latestPerJob.set(key, report);
  }
  const bySha = Arr.groupBy([...latestPerJob.values()], (report) => report.job.sha);
  const shas = Object.entries(bySha)
    .filter(([, jobs]) => passed(jobs))
    .map(([sha]) => sha);
  return shas.slice(0, limit);
};
