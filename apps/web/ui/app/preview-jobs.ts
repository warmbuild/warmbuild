import type { DayStats, JobRow } from "@warmbuild/api";
import { DAY, GB, NOW, scenario, setup } from "./preview-scenario.ts";

const COLD_JOBS_FROM_INDEX = 30;

export const job = (i: number): JobRow => {
  const ranBeforeTheCache = i >= COLD_JOBS_FROM_INDEX;
  const compile = (ranBeforeTheCache ? 420_000 : 180_000) + ((i * 7919) % 240_000);
  const tests = 90_000 + ((i * 104_729) % 120_000);
  const split = {
    compile,
    cache: 20_000 + (i % 4) * 9000,
    assets: 25_000,
    link: 14_000,
    scripts: 8000,
    other: 12_000,
    tests,
    waiting: 45_000 + (i % 3) * 15_000,
    outside: 60_000,
  };
  const pr = i % 3 === 0 ? null : 1200 - i;
  return {
    id: 5000 - i,
    createdAt: NOW - i * 5 * 3600_000,
    workflow: i % 4 === 0 ? "Release" : "CI",
    job: i % 4 === 0 ? "archive" : "build-and-test",
    runId: String(9_000_000 + i),
    runAttempt: 1,
    ref: pr === null ? "refs/heads/main" : `refs/pull/${pr}/merge`,
    sha: `${(0xabcdef12 + i).toString(16)}aa9f00`,
    event: pr === null ? "push" : "pull_request",
    pr,
    wallMs: Object.values(split).reduce((a, b) => a + b, 0),
    split,
    cacheHits: ranBeforeTheCache ? 0 : 3000 + (i % 5) * 200,
    cacheMisses: ranBeforeTheCache ? 3400 : 200 + (i % 7) * 90,
    passed: 640 - (i % 4),
    failed: i % 6 === 0 ? 2 : 0,
    flaky: i % 5 === 0 ? 1 : 0,
  };
};

export const days: Array<DayStats> = Array.from({ length: 30 }, (_, i) => {
  const builds = Math.round(
    40 + 30 * Math.sin(i / 2.3) + (i % 7 === 5 || i % 7 === 6 ? -35 : 0) + i * 1.4,
  );
  const atLeastTwoBuilds = Math.max(2, builds);
  const hits = Math.round(atLeastTwoBuilds * 380 * (0.72 + (i % 5) * 0.04));
  return {
    day: new Date(NOW - (29 - i) * DAY).toISOString().slice(0, 10),
    builds: atLeastTwoBuilds,
    hits,
    misses: Math.round(
      hits * (i === 16 ? 0.75 : i === 17 ? 0.4 : i === 18 ? 0.22 : 0.06 + ((i * 7) % 5) * 0.03),
    ),
    bytesDown: hits * 410_000,
    bytesUp: hits * 40_000,
    durationMs: atLeastTwoBuilds * 6 * 60_000,
  };
});

const setupJob = (
  index: number,
  options: { pr: number | null; minutes: number; hits: number; uploaded: number },
): JobRow => ({
  ...job(index + 1),
  id: 100 - index,
  createdAt: NOW - index * 3 * 3600_000,
  workflow: "CI",
  job: "build-and-test",
  ref: options.pr === null ? "refs/heads/main" : `refs/pull/${options.pr}/merge`,
  event: options.pr === null ? "push" : "pull_request",
  pr: options.pr,
  wallMs: options.minutes * 60_000,
  cacheHits: options.hits,
  cacheMisses: options.hits > 0 ? 40 : 3400,
  uploadedBytes: options.uploaded,
});

const fillRun = (index: number) =>
  setupJob(index, { pr: null, minutes: 7 + 58 / 60, hits: 0, uploaded: 1.4 * GB });

const setupPullRequest = (index: number) =>
  setupJob(index, { pr: 12, minutes: 8 + 5 / 60, hits: 0, uploaded: 0 });

export const setupJobs = (): Array<JobRow> => {
  if (scenario === "first-run") return [setupPullRequest(0)];
  if (scenario === "filled") return [fillRun(0), setupPullRequest(1)];
  return [
    setupJob(0, { pr: 13, minutes: 3 + 41 / 60, hits: 3360, uploaded: 0 }),
    fillRun(1),
    setupPullRequest(2),
  ];
};

export const setupDays: Array<DayStats> = [
  {
    day: new Date(NOW).toISOString().slice(0, 10),
    builds: setup ? setupJobs().length : 0,
    hits: setup ? setupJobs().reduce((sum, row) => sum + row.cacheHits, 0) : 0,
    misses: 3400,
    bytesDown: 0,
    bytesUp: scenario === "first-run" ? 0 : 1.4 * GB,
    durationMs: 20 * 60_000,
  },
];
