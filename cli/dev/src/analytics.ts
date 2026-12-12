import type { StoredCiReport } from "@warmbuild/api";
import type { JobRow } from "@warmbuild/api/web-api-insights";

type Report = StoredCiReport["report"];

export interface TargetTotals {
  readonly name: string;
  readonly compileMs: number;
  readonly taskMs: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
}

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

const COMPARED_FIELDS = ["xcode", "runner", "ref", "event", "sha"] as const;

const ALL_TARGETS = Number.MAX_SAFE_INTEGER;

export const refMatches = (ref: string, branch: string) =>
  ref === branch || ref === `refs/heads/${branch}`;

export const builds = (
  jobs: ReadonlyArray<JobRow>,
  options: { readonly branch?: string | undefined; readonly limit: number },
) =>
  jobs
    .filter((job) => !options.branch || refMatches(job.ref, options.branch))
    .slice(0, options.limit);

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

const missCost = (target: TargetTotals) => target.cacheMisses * Math.max(1, target.compileMs);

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
