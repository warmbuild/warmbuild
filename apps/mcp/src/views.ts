import type { StoredCiReport } from "@warmbuild/api";
import { insightsOf, timeSplit } from "@warmbuild/api/findings/findings";
import { selectionSummary } from "@warmbuild/api/selection-insights";
import { testStats, type TestKind } from "@warmbuild/api/test-stats";
import { refMatches, reportView } from "@warmbuild/dev/analytics/analytics";

// Tool results land in an agent's context, so each view keeps the numbers an agent acts on and
// drops the rest: seconds with one decimal, short lists, no logs.

export const sec = (ms: number) => Math.round(ms / 100) / 10;
export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
const rate = (hits: number, misses: number) =>
  hits + misses === 0 ? null : Math.round((100 * hits) / (hits + misses)) / 100;
const capped = <A>(xs: ReadonlyArray<A>, n: number) => ({
  items: xs.slice(0, n),
  more: Math.max(0, xs.length - n),
});

const splitSec = (split: Readonly<Record<string, number>>) =>
  Object.fromEntries(
    Object.entries(split)
      .filter(([, ms]) => ms >= 50)
      .sort((a, b) => b[1] - a[1])
      .map(([k, ms]) => [k, sec(ms)]),
  );

export const findingsView = (findings: ReturnType<typeof insightsOf>["findings"], limit: number) =>
  findings.slice(0, limit).map((f) => ({
    kind: f.kind,
    title: f.title,
    saveSecPerJob: f.saveMs === null ? null : sec(f.saveMs),
    fix: f.fix,
    items: f.items.slice(0, 5).map((i) => `${i.name}: ${i.value}`),
  }));

export interface ReportFilter {
  readonly jobId?: number | undefined;
  readonly branch?: string | undefined;
  readonly pr?: number | undefined;
}

export const pickReport = (rows: ReadonlyArray<StoredCiReport>, filter: ReportFilter) =>
  rows.find(
    (r) =>
      (filter.jobId === undefined || r.id === filter.jobId) &&
      (filter.branch === undefined || refMatches(r.report.job.ref, filter.branch)) &&
      (filter.pr === undefined || r.report.job.pr === filter.pr),
  );

export const ciReportView = (stored: StoredCiReport, rows: ReadonlyArray<StoredCiReport>) => {
  const r = stored.report;
  const v = reportView(stored, 8);
  const cases = r.tests.flatMap((t) => t.cases);
  const failed = cases.filter((c) => c.runs > 0 && c.failures >= c.runs).map((c) => c.id);
  const flaky = cases.filter((c) => c.failures > 0 && c.failures < c.runs).map((c) => c.id);
  const sum = (f: (t: (typeof r.tests)[number]) => number) => r.tests.reduce((a, t) => a + f(t), 0);
  const xcodeHits = r.builds.reduce((a, b) => a + b.cacheHits, 0);
  const xcodeMisses = r.builds.reduce((a, b) => a + b.cacheMisses, 0);
  const testCache = r.testCache?.targets.length ? r.testCache.targets : null;
  return {
    jobId: stored.id,
    repository: stored.repository,
    at: iso(stored.createdAt),
    workflow: r.job.workflow,
    job: r.job.job,
    ref: r.job.ref,
    sha: r.job.sha.slice(0, 12),
    event: r.job.event,
    pr: r.job.pr,
    xcode: r.job.xcode,
    runner: r.job.runner,
    wallSec: sec(r.finishedAt - r.startedAt),
    timeSec: splitSec(timeSplit(r)),
    cache:
      xcodeHits + xcodeMisses > 0
        ? { hits: xcodeHits, misses: xcodeMisses, hitRate: rate(xcodeHits, xcodeMisses) }
        : null,
    targets: v.targets.map((t) => ({
      name: t.name,
      compileSec: sec(t.compileMs),
      hits: t.cacheHits,
      misses: t.cacheMisses,
    })),
    slowTasks: v.slowTasks
      .slice(0, 5)
      .map((t) => ({ rule: t.rule, item: t.item, target: t.target, sec: sec(t.ms) })),
    tests:
      r.tests.length === 0
        ? null
        : {
            passed: sum((t) => t.passed),
            failed: sum((t) => t.failed),
            flaky: sum((t) => t.flaky),
            skipped: sum((t) => t.skipped),
            failedTests: capped(failed, 10),
            flakyTests: capped(flaky, 10),
            slowest: v.slowTests.slice(0, 5).map((c) => ({ id: c.id, sec: sec(c.ms) })),
          },
    selection: r.selection
      ? {
          ranAll: r.selection.all,
          reason: r.selection.reason,
          selected: r.selection.selectedTests,
          total: r.selection.totalTests,
        }
      : null,
    testCache: testCache
      ? {
          reused: testCache.filter((t) => t.status === "reused").length,
          ran: testCache.filter((t) => t.status !== "reused").length,
          savedSec: sec(
            testCache.filter((t) => t.status === "reused").reduce((a, t) => a + t.durationMs, 0),
          ),
        }
      : null,
    findings: findingsView(insightsOf(stored.repository, rows).findings, 3),
    problems: r.problems.slice(0, 5),
  };
};

export const testsView = (rows: ReadonlyArray<StoredCiReport>, kind: TestKind, limit: number) =>
  testStats(rows, kind, limit).map((t) => ({
    id: t.id,
    jobs: t.jobs,
    flakyJobs: t.flakyJobs,
    failedJobs: t.failedJobs,
    medianSec: sec(t.medianMs),
    maxSec: sec(t.maxMs),
    last: { at: iso(t.lastAt), result: t.lastResult, pr: t.lastPr },
  }));

export const selectionView = (rows: ReadonlyArray<StoredCiReport>, pr: number) => {
  const stored = rows.find((r) => r.report.job.pr === pr && r.report.selection);
  if (!stored) return null;
  const s = stored.report.selection!;
  const misses = selectionSummary(rows)?.misses.filter((m) => m.pr === pr) ?? [];
  return {
    pr,
    jobId: stored.id,
    at: iso(stored.createdAt),
    sha: stored.report.job.sha.slice(0, 12),
    ranAll: s.all,
    reason: s.reason,
    base: s.base,
    changedFiles: s.changed,
    selectedTests: s.selectedTests,
    totalTests: s.totalTests,
    targets: capped(s.targets, 20),
    selected: capped(s.ids, 40),
    missedFailures: misses
      .slice(0, 10)
      .map((m) => ({ test: m.test, sha: m.sha.slice(0, 12), runId: m.runId })),
  };
};

export const insightsView = (repository: string, rows: ReadonlyArray<StoredCiReport>) => {
  const i = insightsOf(repository, rows);
  return {
    repository,
    jobs: i.jobs.length,
    since: i.jobs.length ? iso(i.jobs[i.jobs.length - 1]!.createdAt) : null,
    medianJobSec: splitSec(i.split),
    medianWallSec: sec(median(i.jobs.map((j) => j.wallMs))),
    cacheHitRate: rate(
      i.jobs.reduce((a, j) => a + j.cacheHits, 0),
      i.jobs.reduce((a, j) => a + j.cacheMisses, 0),
    ),
    findings: findingsView(i.findings, 8),
    selection: i.selection
      ? {
          jobs: i.selection.jobs,
          ranAll: i.selection.ranAll,
          medianShare: Math.round(i.selection.medianShare * 100) / 100,
          savedSecPerJob: sec(i.selection.savedMsPerJob),
          missedFailures: i.selection.misses.length,
        }
      : null,
    testCache: i.testCache
      ? {
          jobs: i.testCache.jobs,
          nothingRan: i.testCache.nothingRan,
          reusedTargets: i.testCache.reusedTargets,
          savedSecPerJob: sec(i.testCache.savedMsPerJob),
        }
      : null,
  };
};

const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
