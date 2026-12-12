import type { CiReport } from "./ci-report/ci-report.ts";

export interface TestCacheSummary {
  readonly jobs: number;
  readonly nothingRan: number;
  readonly reusedTargets: number;
  readonly ranTargets: number;
  readonly savedMs: number;
  readonly savedMsPerJob: number;
}

const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

export const testCacheSummary = (
  reports: ReadonlyArray<{ readonly report: CiReport }>,
): TestCacheSummary | null => {
  const jobs = reports
    .map((r) => r.report.testCache)
    .filter((t): t is NonNullable<CiReport["testCache"]> => !!t && t.targets.length > 0);
  if (jobs.length === 0) return null;
  const saved = jobs.map((j) =>
    j.targets.filter((t) => t.status === "reused").reduce((a, t) => a + t.durationMs, 0),
  );
  return {
    jobs: jobs.length,
    nothingRan: jobs.filter((j) => j.targets.every((t) => t.status === "reused")).length,
    reusedTargets: jobs.reduce(
      (a, j) => a + j.targets.filter((t) => t.status === "reused").length,
      0,
    ),
    ranTargets: jobs.reduce((a, j) => a + j.targets.filter((t) => t.status !== "reused").length, 0),
    savedMs: Math.round(saved.reduce((a, b) => a + b, 0)),
    savedMsPerJob: Math.round(median(saved)),
  };
};
