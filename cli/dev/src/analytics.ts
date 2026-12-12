import type { StoredCiReport } from "@warmbuild/api";
import type { FindingView, Insights, JobRow } from "@warmbuild/api/web-api-insights";

// Read-only views of the CI report data the dashboard shows: what CI jobs spent their time on, how
// the cache did per target, and the findings. Names, durations and counts only; no source or logs.

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const padLeft = (s: string, n: number) => (s.length >= n ? s : " ".repeat(n - s.length) + s);

// A table cell: text padded to a width, on the right ("left") or the left ("right").
type Cell = readonly [text: string, width: number, align?: "left" | "right"];

const cells = (row: ReadonlyArray<Cell>) =>
  row.map(([text, width, align]) => (align === "right" ? padLeft : pad)(text, width)).join(" ");

export const duration = (ms: number) => {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
};

const day = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const rate = (hits: number, misses: number) =>
  hits + misses === 0 ? "-" : `${Math.round((100 * hits) / (hits + misses))}%`;
const shortRef = (ref: string) =>
  ref.replace(/^refs\/heads\//, "").replace(/^refs\/pull\/(\d+)\/merge$/, "PR #$1");
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// Slow tasks, slow tests and finding items listed per report; the rest are in --json.
const SHOWN_SLOW = 10;
const SHOWN_ITEMS = 8;

// `main` and `refs/heads/main` name the same branch.
export const refMatches = (ref: string, branch: string) =>
  ref === branch || ref === `refs/heads/${branch}`;

export const builds = (
  jobs: ReadonlyArray<JobRow>,
  options: { readonly branch?: string | undefined; readonly limit: number },
) =>
  jobs
    .filter((job) => !options.branch || refMatches(job.ref, options.branch))
    .slice(0, options.limit);

const BUILDS_HEAD: ReadonlyArray<Cell> = [
  ["id", 7],
  ["when (UTC)", 16],
  ["job", 22],
  ["ref", 18],
  ["wall", 12, "right"],
  ["hits", 6, "right"],
  ["misses", 6, "right"],
  ["rate", 5, "right"],
];

const testsText = (job: JobRow) =>
  job.passed + job.failed + job.flaky === 0
    ? "-"
    : `${job.passed} passed, ${job.failed} failed, ${job.flaky} flaky`;

const buildRow = (job: JobRow) => {
  const row: ReadonlyArray<Cell> = [
    [String(job.id), 7],
    [day(job.createdAt), 16],
    [`${job.workflow}/${job.job}`.slice(0, 22), 22],
    [shortRef(job.ref).slice(0, 18), 18],
    [duration(job.wallMs), 12, "right"],
    [String(job.cacheHits), 6, "right"],
    [String(job.cacheMisses), 6, "right"],
    [rate(job.cacheHits, job.cacheMisses), 5, "right"],
  ];
  return `${cells(row)}  ${testsText(job)}`;
};

export const formatBuilds = (repository: string, jobs: ReadonlyArray<JobRow>) => {
  if (jobs.length === 0) return [`${repository}: no CI reports yet`];
  return [
    `${repository}: ${plural(jobs.length, "job")}, newest first`,
    "",
    `${cells(BUILDS_HEAD)}  tests`,
    ...jobs.map(buildRow),
  ];
};

export const formatSplit = (split: Readonly<Record<string, number>>) =>
  Object.entries(split)
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, ms]) => `${k} ${duration(ms)}`)
    .join(", ");

type Report = StoredCiReport["report"];

interface TargetTotals {
  readonly name: string;
  readonly compileMs: number;
  readonly taskMs: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
}

// Each target's compile time and cache results summed over the job's builds.
const targetTotals = (report: Report) => {
  const totals = new Map<string, TargetTotals>();
  for (const target of report.builds.flatMap((build) => build.targets)) {
    const sum = totals.get(target.name);
    totals.set(target.name, {
      name: target.name,
      compileMs: (sum?.compileMs ?? 0) + target.compileMs,
      taskMs: (sum?.taskMs ?? 0) + target.taskMs,
      cacheHits: (sum?.cacheHits ?? 0) + target.cacheHits,
      cacheMisses: (sum?.cacheMisses ?? 0) + target.cacheMisses,
    });
  }
  return [...totals.values()];
};

// Wall time per build category, summed over the job's builds.
const categoryTotals = (report: Report) => {
  const totals: Record<string, number> = {};
  for (const build of report.builds) {
    for (const [category, stats] of Object.entries(build.categories)) {
      totals[category] = (totals[category] ?? 0) + stats.wallMs;
    }
  }
  return totals;
};

const byCompileTime = (a: TargetTotals, b: TargetTotals) =>
  b.compileMs - a.compileMs || b.taskMs - a.taskMs;

// One job's report, condensed: what the time went to, targets by compile time with their cache
// hits and misses, the slowest tasks and the slowest tests.
export const reportView = (stored: StoredCiReport, top = 15) => {
  const r = stored.report;
  return {
    id: stored.id,
    repository: stored.repository,
    createdAt: stored.createdAt,
    job: r.job,
    wallMs: r.finishedAt - r.startedAt,
    cache: r.cache,
    categories: categoryTotals(r),
    targets: targetTotals(r).sort(byCompileTime).slice(0, top),
    slowTasks: r.builds
      .flatMap((b) => b.slowTasks)
      .sort((a, b) => b.ms - a.ms)
      .slice(0, top),
    slowTests: r.tests
      .flatMap((t) => t.cases)
      .sort((a, b) => b.ms - a.ms)
      .slice(0, top),
    tests: r.tests.map((t) => ({
      title: t.title,
      destination: t.destination,
      wallMs: t.wallMs,
      passed: t.passed,
      failed: t.failed,
      flaky: t.flaky,
      skipped: t.skipped,
    })),
  };
};

type ReportView = ReturnType<typeof reportView>;

const jobHeadline = (view: ReportView) => {
  const job = view.job;
  const pr = job.pr ? ` #${job.pr}` : "";
  return (
    `${view.repository} job ${view.id}: ${job.workflow}/${job.job} on ${shortRef(job.ref)} ` +
    `(${job.sha.slice(0, 8)}, ${job.event}${pr}), ${day(view.createdAt)} UTC`
  );
};

const cacheLine = (cache: NonNullable<ReportView["cache"]>) =>
  `Cache: ${cache.hits} hits, ${cache.misses} misses (${rate(cache.hits, cache.misses)}), ` +
  `${(cache.bytesDown / 1e6).toFixed(1)} MB down`;

const TARGETS_HEAD: ReadonlyArray<Cell> = [
  ["target", 32],
  ["compile", 12, "right"],
  ["hits", 6, "right"],
  ["misses", 6, "right"],
  ["rate", 5, "right"],
];

const targetRow = (target: TargetTotals) =>
  cells([
    [target.name.slice(0, 32), 32],
    [duration(target.compileMs), 12, "right"],
    [String(target.cacheHits), 6, "right"],
    [String(target.cacheMisses), 6, "right"],
    [rate(target.cacheHits, target.cacheMisses), 5, "right"],
  ]);

const targetLines = (view: ReportView) =>
  view.targets.length ? ["", cells(TARGETS_HEAD), ...view.targets.map(targetRow)] : [];

const slowTaskLines = (view: ReportView) => {
  if (!view.slowTasks.length) return [];
  const tasks = view.slowTasks.slice(0, SHOWN_SLOW);
  const line = (task: ReportView["slowTasks"][number]) =>
    `  ${padLeft(duration(task.ms), 10)}  ${task.rule} ${task.item} (${task.target})`;
  return ["", "Slowest tasks:", ...tasks.map(line)];
};

const testRunLines = (view: ReportView) =>
  view.tests.flatMap((t) => [
    "",
    `Tests ${t.title} on ${t.destination}: ${t.passed} passed, ${t.failed} failed, ` +
      `${t.flaky} flaky, ${t.skipped} skipped, ${duration(t.wallMs)}`,
  ]);

const slowTestLines = (view: ReportView) => {
  if (!view.slowTests.length) return [];
  const tests = view.slowTests.slice(0, SHOWN_SLOW);
  const line = (test: ReportView["slowTests"][number]) =>
    `  ${padLeft(duration(test.ms), 10)}  ${test.id} (${test.result})`;
  return ["Slowest tests:", ...tests.map(line)];
};

export const formatReport = (stored: StoredCiReport) => {
  const view = reportView(stored);
  const split = formatSplit(view.categories);
  return [
    jobHeadline(view),
    `Xcode ${view.job.xcode || "?"}, runner ${view.job.runner || "?"}, ${duration(view.wallMs)}`,
    ...(view.cache ? [cacheLine(view.cache)] : []),
    ...(split ? [`Build time: ${split}`] : []),
    ...targetLines(view),
    ...slowTaskLines(view),
    ...testRunLines(view),
    ...slowTestLines(view),
  ];
};

const findingLines = (finding: FindingView) => {
  const saves = finding.saveMs ? ` (estimated ${duration(finding.saveMs)} per job)` : "";
  return [
    "",
    `${finding.title}${saves}`,
    `  ${finding.detail}`,
    ...(finding.fix ? [`  Fix: ${finding.fix}`] : []),
    ...finding.items.slice(0, SHOWN_ITEMS).map((item) => `  - ${item.name}: ${item.value}`),
  ];
};

export const formatFindings = (insights: Insights) => {
  const jobs = insights.jobs.length;
  if (insights.findings.length === 0) {
    return [`${insights.repository}: no findings over the last ${jobs} jobs`];
  }
  const count = plural(insights.findings.length, "finding");
  const split = formatSplit(insights.split);
  return [
    `${insights.repository}: ${count} over the last ${jobs} jobs`,
    ...(split ? [`Median job: ${split}`] : []),
    ...(insights.findings as ReadonlyArray<FindingView>).flatMap(findingLines),
  ];
};

// A target's cache results over recent jobs, and what differed between the newest job and the last
// one in which the target had no misses. Keys are hashes, so this cannot say which input changed;
// it says which of the job's recorded circumstances did.
export interface TargetJob {
  readonly id: number;
  readonly createdAt: number;
  readonly sha: string;
  readonly ref: string;
  readonly event: string;
  readonly xcode: string;
  readonly runner: string;
  readonly hits: number;
  readonly misses: number;
}

// The job's results for the target, or undefined when its builds do not have it.
const targetJob = (stored: StoredCiReport, target: string): TargetJob | undefined => {
  const builds = stored.report.builds.flatMap((build) => build.targets);
  const entries = builds.filter((entry) => entry.name === target);
  if (entries.length === 0) return undefined;
  const job = stored.report.job;
  return {
    id: stored.id,
    createdAt: stored.createdAt,
    sha: job.sha,
    ref: job.ref,
    event: job.event,
    xcode: job.xcode,
    runner: job.runner,
    hits: entries.reduce((sum, entry) => sum + entry.cacheHits, 0),
    misses: entries.reduce((sum, entry) => sum + entry.cacheMisses, 0),
  };
};

const COMPARED_FIELDS = ["xcode", "runner", "ref", "event", "sha"] as const;

// Every target of a job is ranked, not only the 15 a report shows.
const ALL_TARGETS = Number.MAX_SAFE_INTEGER;

const missCost = (target: TargetTotals) => target.cacheMisses * Math.max(1, target.compileMs);

// The targets of one job that missed the cache, the costliest first: misses weighted by their
// compile time, so a big target with a few misses comes before a tiny one with many.
export const missingTargets = (stored: StoredCiReport, limit: number) =>
  reportView(stored, ALL_TARGETS)
    .targets.filter((target) => target.cacheMisses > 0)
    .sort((a, b) => missCost(b) - missCost(a))
    .slice(0, limit);

export const targetHistory = (target: string, reports: ReadonlyArray<StoredCiReport>) => {
  const newestFirst = [...reports].sort((a, b) => b.createdAt - a.createdAt);
  const jobs = newestFirst.flatMap((stored) => targetJob(stored, target) ?? []);
  const newest = jobs[0];
  const lastFullHit = jobs.find((job) => job.misses === 0 && job.hits > 0);
  const compared = newest && lastFullHit && newest !== lastFullHit;
  const changed = compared
    ? COMPARED_FIELDS.filter((field) => newest[field] !== lastFullHit[field]).map((field) => ({
        field,
        from: lastFullHit[field],
        to: newest[field],
      }))
    : [];
  return { target, jobs, lastFullHit: lastFullHit?.id ?? null, changed };
};

type TargetHistory = ReturnType<typeof targetHistory>;

const HISTORY_HEAD: ReadonlyArray<Cell> = [
  ["job", 7],
  ["when (UTC)", 16],
  ["ref", 18],
  ["xcode", 10],
  ["hits", 6, "right"],
  ["misses", 6, "right"],
];

const historyRow = (job: TargetJob) =>
  cells([
    [String(job.id), 7],
    [day(job.createdAt), 16],
    [shortRef(job.ref).slice(0, 18), 18],
    [job.xcode.slice(0, 10), 10],
    [String(job.hits), 6, "right"],
    [String(job.misses), 6, "right"],
  ]);

// What the newest job's misses compare with.
const verdict = (history: TargetHistory, newest: TargetJob) => {
  if (newest.misses === 0) return `The newest job had no misses in ${history.target}.`;
  if (history.lastFullHit === null) return `No recent job had ${history.target} without misses.`;
  if (history.changed.length === 0) {
    return (
      `Job ${history.lastFullHit} had no misses in ${history.target}; it ran with the same ` +
      `Xcode, runner, ref, event and commit as job ${newest.id}.`
    );
  }
  const changes = history.changed.map((c) => `${c.field} ${c.from} → ${c.to}`).join(", ");
  return `Since job ${history.lastFullHit} (no misses): ${changes}.`;
};

export const formatTargetHistory = (history: TargetHistory, repository: string) => {
  const newest = history.jobs[0];
  if (!newest) {
    return [
      `${repository}: no recent job reports the target ${history.target} ` +
        '(names are as in "warmbuild report")',
    ];
  }
  return [
    `${history.target} in ${repository}, newest first:`,
    cells(HISTORY_HEAD),
    ...history.jobs.map(historyRow),
    "",
    verdict(history, newest),
    "Cache keys are hashes: this compares the jobs' recorded Xcode, runner, ref, event and " +
      "commit, not the keys' inputs.",
  ];
};
