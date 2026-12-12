import type { StoredCiReport } from "@warmbuild/api";
import { insightsOf, timeSplit } from "@warmbuild/api/findings";
import { selectionSummary } from "@warmbuild/api/selection-insights";
import { testStats, type TestKind } from "@warmbuild/api/test-stats";
import { missingTargets, refMatches, reportView, targetHistory } from "@warmbuild/dev/analytics";

// What the tools return. Tool results land in an agent's context, so each view keeps the numbers an
// agent acts on and drops the rest: seconds with one decimal, short lists, no logs. The data is the
// same the CLI's `--json` and the dashboard read (Analytics.ts, Findings.ts).

export const sec = (ms: number) => Math.round(ms / 100) / 10;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
const rate = (hits: number, misses: number) =>
  hits + misses === 0 ? null : Math.round((100 * hits) / (hits + misses)) / 100;
const capped = <A>(xs: ReadonlyArray<A>, n: number) => ({
  items: xs.slice(0, n),
  more: Math.max(0, xs.length - n),
});

// Nonzero parts, largest first, in seconds.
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

// One CI job: where its minutes went, how the cache did, tests, and the repository's findings.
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
    // The job's wall time split by kind of work; "outside" is checkout, dependencies and other steps.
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

// Why a target missed the cache: its hits and misses over recent jobs, and which recorded
// circumstances changed since the last job without misses. Without a target: the newest job's
// targets with the most misses, and the history of the first.
export const cacheMissView = (
  rows: ReadonlyArray<StoredCiReport>,
  target: string | undefined,
  jobs: number,
) => {
  const recent = rows.slice(0, jobs);
  const newest = recent[0];
  let candidates: Array<{ name: string; hits: number; misses: number; compileSec: number }> = [];
  if (target === undefined && newest) {
    candidates = missingTargets(newest, 5).map((t) => ({
      name: t.name,
      hits: t.cacheHits,
      misses: t.cacheMisses,
      compileSec: sec(t.compileMs),
    }));
  }
  const name = target ?? candidates[0]?.name;
  if (name === undefined) {
    return {
      target: null,
      candidates,
      jobs: [],
      lastJobWithoutMisses: null,
      changed: [],
      verdict: newest ? "The newest job had no cache misses." : "No CI reports yet.",
    };
  }
  const h = targetHistory(name, recent);
  const latest = h.jobs[0];
  const changed = h.changed.map((c) => ({
    field: c.field,
    from: c.field === "sha" ? c.from.slice(0, 12) : c.from,
    to: c.field === "sha" ? c.to.slice(0, 12) : c.to,
  }));
  const fields = new Set(changed.map((c) => c.field));
  const verdict = !latest
    ? `No recent job reports the target ${name}; target names are as in latest_ci_report.`
    : latest.misses === 0
      ? `The newest job had no misses in ${name}.`
      : h.lastFullHit === null
        ? `No recent job built ${name} without misses: CI may not fill the cache for it (only pushes to the default branch write), or one of its inputs changes on every build (a generated file, a build number, a timestamp).`
        : fields.has("xcode")
          ? "Xcode changed since the last job without misses; keys differ between Xcode versions, so the cache refills on the next default-branch build."
          : fields.has("runner")
            ? "The runner image changed since the last job without misses; a different SDK or toolchain gives different keys."
            : changed.length === 0
              ? `Job ${h.lastFullHit} had the same Xcode, runner, ref, event and commit without misses: the cache entries were likely gone (expired after 14 days) or the build ran different settings.`
              : `Since job ${h.lastFullHit} (no misses) the ${[...fields].join(", ")} changed: sources or settings that differ from what CI built miss until the default branch builds them.`;
  return {
    target: name,
    candidates,
    jobs: h.jobs.slice(0, 10).map((j) => ({
      jobId: j.id,
      at: iso(j.createdAt),
      ref: j.ref,
      sha: j.sha.slice(0, 12),
      xcode: j.xcode,
      hits: j.hits,
      misses: j.misses,
    })),
    lastJobWithoutMisses: h.lastFullHit,
    changed,
    verdict: `${verdict} Cache keys are hashes, so this compares each job's recorded Xcode, runner, ref, event and commit, not the keys' inputs.`,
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

// The tests a pull request's newest selecting job ran, why, and default-branch failures it skipped.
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
    // Why: the change that made everything run, or how the diff was read.
    reason: s.reason,
    base: s.base,
    changedFiles: s.changed,
    selectedTests: s.selectedTests,
    totalTests: s.totalTests,
    targets: capped(s.targets, 20),
    selected: capped(s.ids, 40),
    // Tests that failed on the default branch after this pull request merged, which its selection skipped.
    missedFailures: misses
      .slice(0, 10)
      .map((m) => ({ test: m.test, sha: m.sha.slice(0, 12), runId: m.runId })),
  };
};

// The repository over its recent jobs: the median job, findings, test selection and test cache.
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
