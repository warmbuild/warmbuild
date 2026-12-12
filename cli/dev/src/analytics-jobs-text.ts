import type { JobRow } from "@warmbuild/api/web-api-insights";
import type { TargetJob, targetHistory } from "./analytics.ts";
import { type Cell, cells, day, duration, plural, rate, shortRef } from "./analytics-table.ts";

type TargetHistory = ReturnType<typeof targetHistory>;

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

const HISTORY_HEAD: ReadonlyArray<Cell> = [
  ["job", 7],
  ["when (UTC)", 16],
  ["ref", 18],
  ["xcode", 10],
  ["hits", 6, "right"],
  ["misses", 6, "right"],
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

const historyRow = (job: TargetJob) =>
  cells([
    [String(job.id), 7],
    [day(job.createdAt), 16],
    [shortRef(job.ref).slice(0, 18), 18],
    [job.xcode.slice(0, 10), 10],
    [String(job.hits), 6, "right"],
    [String(job.misses), 6, "right"],
  ]);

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
