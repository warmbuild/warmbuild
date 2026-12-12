import type { CiReport } from "../ci-report/ci-report.ts";
import { crashGroups, withoutCrashTexts } from "../ci-report/crashes.ts";
import { selectionSummary } from "../selection-insights.ts";
import { testCacheSummary } from "../test-cache-insights.ts";
import { typecheckView } from "../ci-report/typecheck.ts";
import { modulesView } from "../ci-report/modules.ts";
import { environmentView } from "../ci-report/environment.ts";
import { jobCacheability } from "../ci-report/cacheability.ts";
import { median, sum } from "../report-figures.ts";
import { assets, slowModules } from "./compile.ts";
import { targetMisses } from "./cache-misses.ts";
import { flakyTests, simulator, slowTests } from "./tests.ts";
import { compilerCrashes, moduleSplit, typecheck } from "./code.ts";
import { packageFetch, statCache, uncacheable } from "./cache-setup.ts";

export const SplitKeys = [
  "compile",
  "cache",
  "assets",
  "link",
  "scripts",
  "other",
  "tests",
  "waiting",
  "outside",
] as const;
export type SplitKey = (typeof SplitKeys)[number];
export type TimeSplit = Record<SplitKey, number>;

export interface Finding {
  readonly kind:
    | "assets"
    | "cache-misses"
    | "slow-module"
    | "slow-tests"
    | "flaky-tests"
    | "simulator-wait"
    | "test-teardown"
    | "stat-cache"
    | "slow-typecheck"
    | "typecheck-errors"
    | "module-split"
    | "uncacheable"
    | "package-fetch"
    | "compiler-crash";
  readonly title: string;
  readonly detail: string;
  readonly fix: string;
  readonly saveMs: number | null;
  readonly items: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

export const timeSplit = (r: CiReport): TimeSplit => {
  const split = Object.fromEntries(SplitKeys.map((k) => [k, 0])) as TimeSplit;
  for (const b of r.builds)
    for (const [k, v] of Object.entries(b.categories))
      if (k in split) split[k as SplitKey] += v.shareMs;
  for (const t of r.tests) {
    split.tests += t.testMs;
    split.waiting += t.waitMs + t.afterMs;
  }
  const inside = sum(r.builds.map((b) => b.wallMs)) + sum(r.tests.map((t) => t.wallMs));
  split.outside = Math.max(0, r.finishedAt - r.startedAt - inside);
  return split;
};

export const findings = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  if (reports.length === 0) return [];
  const recent = reports.slice(0, 30);
  return [
    ...assets(recent),
    ...targetMisses(recent),
    ...slowModules(recent),
    ...slowTests(recent),
    ...flakyTests(recent),
    ...simulator(recent),
    ...statCache(recent),
    ...typecheck(recent),
    ...moduleSplit(reports.slice(0, 60)),
    ...uncacheable(recent),
    ...packageFetch(recent),
    ...compilerCrashes(recent),
  ].sort((a, b) => (b.saveMs ?? -1) - (a.saveMs ?? -1));
};

const jobRow = (id: number, createdAt: number, r: CiReport) => ({
  id,
  createdAt,
  workflow: r.job.workflow,
  job: r.job.job,
  runId: r.job.runId,
  runAttempt: r.job.runAttempt,
  ref: r.job.ref,
  sha: r.job.sha,
  event: r.job.event,
  pr: r.job.pr,
  wallMs: r.finishedAt - r.startedAt,
  split: timeSplit(r),
  cacheHits: sum(r.builds.map((b) => b.cacheHits)),
  cacheMisses: sum(r.builds.map((b) => b.cacheMisses)),
  passed: sum(r.tests.map((t) => t.passed)),
  failed: sum(r.tests.map((t) => t.failed)),
  flaky: sum(r.tests.map((t) => t.flaky)),
  cacheable: jobCacheability(r.builds)?.cacheable ?? null,
  uncacheable: jobCacheability(r.builds)?.uncacheable ?? null,
  uploadedBytes: r.cache?.bytesUp ?? null,
});

export const insightsOf = (
  repository: string,
  rows: ReadonlyArray<{
    readonly id: number;
    readonly createdAt: number;
    readonly report: CiReport;
  }>,
) => {
  const jobs = rows.map((r) => jobRow(r.id, r.createdAt, r.report));
  const split = Object.fromEntries(
    SplitKeys.map((k) => [k, Math.round(median(jobs.map((j) => j.split[k] ?? 0)))]),
  );
  return {
    repository,
    jobs,
    split,
    findings: findings(rows.map((r) => r.report)),
    latest: rows[0] ? withoutCrashTexts(rows[0].report) : null,
    selection: selectionSummary(rows),
    testCache: testCacheSummary(rows),
    crashes: crashGroups(rows),
    typecheck: typecheckView(rows.map((r) => r.report)),
    modules: modulesView(rows.map((r) => r.report)),
    environment: environmentView(rows),
  };
};
