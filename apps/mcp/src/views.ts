import type { StoredCiReport } from "@warmbuild/api";
import type { TestCacheTarget, TestSelection } from "@warmbuild/api/ci-report/ci-report";
import { insightsOf, timeSplit } from "@warmbuild/api/findings/findings";
import { median, sum } from "@warmbuild/api/report-figures";
import { selectionSummary } from "@warmbuild/api/selection-insights";
import { testStats, type TestKind } from "@warmbuild/api/test-stats";
import { refMatches, reportView } from "@warmbuild/dev/analytics/analytics";
import { Array, Result } from "effect";

// Tool results land in an agent's context, so each view keeps the numbers an agent acts on and
// drops the rest: seconds with one decimal, short lists, no logs.

const SHORT_SHA_LENGTH = 12;
// sec() rounds anything shorter to 0.
const MIN_LISTED_MS = 50;
const REPORT_TARGETS = 8;
const REPORT_SLOW_TASKS = 5;
const REPORT_SLOWEST_TESTS = 5;
const REPORT_LISTED_TESTS = 10;
const REPORT_FINDINGS = 3;
const REPORT_PROBLEMS = 5;
const FINDING_ITEMS = 5;
const INSIGHT_FINDINGS = 8;
const SELECTION_TARGETS = 20;
const SELECTION_IDS = 40;
const SELECTION_MISSED_FAILURES = 10;

type Report = StoredCiReport["report"];
type ReportView = ReturnType<typeof reportView>;
type Findings = ReturnType<typeof insightsOf>["findings"];
type SelectingReport = StoredCiReport & { readonly report: { readonly selection: TestSelection } };

export const sec = (ms: number) => Math.round(ms / 100) / 10;
export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
export const shortSha = (sha: string) => sha.slice(0, SHORT_SHA_LENGTH);

const rate = (hits: number, misses: number) =>
  hits + misses === 0 ? null : Math.round((100 * hits) / (hits + misses)) / 100;

const capped = <A>(items: ReadonlyArray<A>, limit: number) => ({
  items: items.slice(0, limit),
  more: Math.max(0, items.length - limit),
});

const splitSec = (split: Readonly<Record<string, number>>) =>
  Object.fromEntries(
    Object.entries(split)
      .filter(([, ms]) => ms >= MIN_LISTED_MS)
      .toSorted((a, b) => b[1] - a[1])
      .map(([kind, ms]) => [kind, sec(ms)]),
  );

const findingsView = (findings: Findings, limit: number) =>
  findings.slice(0, limit).map((finding) => ({
    kind: finding.kind,
    title: finding.title,
    saveSecPerJob: finding.saveMs === null ? null : sec(finding.saveMs),
    fix: finding.fix,
    items: finding.items.slice(0, FINDING_ITEMS).map((item) => `${item.name}: ${item.value}`),
  }));

export interface ReportFilter {
  readonly jobId?: number | undefined;
  readonly branch?: string | undefined;
  readonly pr?: number | undefined;
}

const matchesFilter = (filter: ReportFilter) => (stored: StoredCiReport) =>
  (filter.jobId === undefined || stored.id === filter.jobId) &&
  (filter.branch === undefined || refMatches(stored.report.job.ref, filter.branch)) &&
  (filter.pr === undefined || stored.report.job.pr === filter.pr);

export const pickReport = (rows: ReadonlyArray<StoredCiReport>, filter: ReportFilter) =>
  rows.find(matchesFilter(filter));

const jobHeader = (stored: StoredCiReport) => {
  const job = stored.report.job;
  return {
    jobId: stored.id,
    repository: stored.repository,
    at: iso(stored.createdAt),
    workflow: job.workflow,
    job: job.job,
    ref: job.ref,
    sha: shortSha(job.sha),
    event: job.event,
    pr: job.pr,
    xcode: job.xcode,
    runner: job.runner,
  };
};

const xcodeCacheView = (report: Report) => {
  const hits = sum(report.builds.map((build) => build.cacheHits));
  const misses = sum(report.builds.map((build) => build.cacheMisses));
  if (hits + misses === 0) return null;
  return { hits, misses, hitRate: rate(hits, misses) };
};

const targetsView = (view: ReportView) =>
  view.targets.map((target) => ({
    name: target.name,
    compileSec: sec(target.compileMs),
    hits: target.cacheHits,
    misses: target.cacheMisses,
  }));

const slowTasksView = (view: ReportView) =>
  view.slowTasks.slice(0, REPORT_SLOW_TASKS).map((task) => ({
    rule: task.rule,
    item: task.item,
    target: task.target,
    sec: sec(task.ms),
  }));

type TestCase = Report["tests"][number]["cases"][number];

const failedEveryRun = (testCase: TestCase) =>
  testCase.runs > 0 && testCase.failures >= testCase.runs;

const passedOnRetry = (testCase: TestCase) =>
  testCase.failures > 0 && testCase.failures < testCase.runs;

const testResultsView = (report: Report, view: ReportView) => {
  if (report.tests.length === 0) return null;
  const cases = report.tests.flatMap((run) => run.cases);
  const failed = cases.filter(failedEveryRun).map((testCase) => testCase.id);
  const flaky = cases.filter(passedOnRetry).map((testCase) => testCase.id);
  const slowest = view.slowTests.slice(0, REPORT_SLOWEST_TESTS);
  return {
    passed: sum(report.tests.map((run) => run.passed)),
    failed: sum(report.tests.map((run) => run.failed)),
    flaky: sum(report.tests.map((run) => run.flaky)),
    skipped: sum(report.tests.map((run) => run.skipped)),
    failedTests: capped(failed, REPORT_LISTED_TESTS),
    flakyTests: capped(flaky, REPORT_LISTED_TESTS),
    slowest: slowest.map((testCase) => ({ id: testCase.id, sec: sec(testCase.ms) })),
  };
};

const reportSelectionView = (selection: Report["selection"]) => {
  if (!selection) return null;
  return {
    ranAll: selection.all,
    reason: selection.reason,
    selected: selection.selectedTests,
    total: selection.totalTests,
  };
};

const reusedOrRan = (target: TestCacheTarget) =>
  target.status === "reused" ? Result.succeed(target) : Result.fail(target);

const testCacheView = (testCache: Report["testCache"]) => {
  if (!testCache?.targets.length) return null;
  const [reused, ran] = Array.partition(testCache.targets, reusedOrRan);
  return {
    reused: reused.length,
    ran: ran.length,
    savedSec: sec(sum(reused.map((target) => target.durationMs))),
  };
};

export const ciReportView = (stored: StoredCiReport, rows: ReadonlyArray<StoredCiReport>) => {
  const report = stored.report;
  const view = reportView(stored, REPORT_TARGETS);
  const findings = insightsOf(stored.repository, rows).findings;
  return {
    ...jobHeader(stored),
    wallSec: sec(report.finishedAt - report.startedAt),
    timeSec: splitSec(timeSplit(report)),
    cache: xcodeCacheView(report),
    targets: targetsView(view),
    slowTasks: slowTasksView(view),
    tests: testResultsView(report, view),
    selection: reportSelectionView(report.selection),
    testCache: testCacheView(report.testCache),
    findings: findingsView(findings, REPORT_FINDINGS),
    problems: report.problems.slice(0, REPORT_PROBLEMS),
  };
};

export const testsView = (rows: ReadonlyArray<StoredCiReport>, kind: TestKind, limit: number) =>
  testStats(rows, kind, limit).map((test) => ({
    id: test.id,
    jobs: test.jobs,
    flakyJobs: test.flakyJobs,
    failedJobs: test.failedJobs,
    medianSec: sec(test.medianMs),
    maxSec: sec(test.maxMs),
    last: { at: iso(test.lastAt), result: test.lastResult, pr: test.lastPr },
  }));

const selectingFor =
  (pr: number) =>
  (stored: StoredCiReport): stored is SelectingReport =>
    stored.report.job.pr === pr && Boolean(stored.report.selection);

const missedFailuresOf = (rows: ReadonlyArray<StoredCiReport>, pr: number) => {
  const misses = selectionSummary(rows)?.misses.filter((miss) => miss.pr === pr) ?? [];
  return misses.slice(0, SELECTION_MISSED_FAILURES).map((miss) => ({
    test: miss.test,
    sha: shortSha(miss.sha),
    runId: miss.runId,
  }));
};

export const selectionView = (rows: ReadonlyArray<StoredCiReport>, pr: number) => {
  const stored = rows.find(selectingFor(pr));
  if (!stored) return null;
  const selection = stored.report.selection;
  return {
    pr,
    jobId: stored.id,
    at: iso(stored.createdAt),
    sha: shortSha(stored.report.job.sha),
    ranAll: selection.all,
    reason: selection.reason,
    base: selection.base,
    changedFiles: selection.changed,
    selectedTests: selection.selectedTests,
    totalTests: selection.totalTests,
    targets: capped(selection.targets, SELECTION_TARGETS),
    selected: capped(selection.ids, SELECTION_IDS),
    missedFailures: missedFailuresOf(rows, pr),
  };
};

export const insightsView = (repository: string, rows: ReadonlyArray<StoredCiReport>) => {
  const insights = insightsOf(repository, rows);
  const jobs = insights.jobs;
  const oldest = jobs.at(-1);
  const selection = insights.selection;
  const testCache = insights.testCache;
  return {
    repository,
    jobs: jobs.length,
    since: oldest ? iso(oldest.createdAt) : null,
    medianJobSec: splitSec(insights.split),
    medianWallSec: sec(median(jobs.map((job) => job.wallMs))),
    cacheHitRate: rate(
      sum(jobs.map((job) => job.cacheHits)),
      sum(jobs.map((job) => job.cacheMisses)),
    ),
    findings: findingsView(insights.findings, INSIGHT_FINDINGS),
    selection: selection
      ? {
          jobs: selection.jobs,
          ranAll: selection.ranAll,
          medianShare: Math.round(selection.medianShare * 100) / 100,
          savedSecPerJob: sec(selection.savedMsPerJob),
          missedFailures: selection.misses.length,
        }
      : null,
    testCache: testCache
      ? {
          jobs: testCache.jobs,
          nothingRan: testCache.nothingRan,
          reusedTargets: testCache.reusedTargets,
          savedSecPerJob: sec(testCache.savedMsPerJob),
        }
      : null,
  };
};
