import { Array as Arr } from "effect";
import type { BenchmarkSpeedup, GitHubJob, GitHubRun } from "./ci-checkup.ts";
import { percentile, round, seconds } from "./ci-checkup-statistics.ts";
import type { categoryTotals } from "./ci-checkup-steps.ts";
import type { StepCategory } from "./step-category.ts";

const PULL_REQUEST_EVENTS = new Set(["pull_request", "pull_request_target"]);

const jobStart = (job: GitHubJob) => job.created_at ?? job.started_at ?? undefined;

const attemptKey = (job: GitHubJob) => `${job.run_id}#${job.run_attempt ?? 1}`;

export const prFeedback = (
  jobs: ReadonlyArray<GitHubJob>,
  runs: ReadonlyMap<number, GitHubRun>,
) => {
  const prJobs = jobs.filter((job) => PULL_REQUEST_EVENTS.has(runs.get(job.run_id)?.event ?? ""));
  const perAttempt = Object.values(Arr.groupBy(prJobs, attemptKey)).map((group) =>
    Math.max(...group.map((job) => seconds(jobStart(job), job.completed_at))),
  );
  if (perAttempt.length === 0) return undefined;
  return {
    runs: perAttempt.length,
    medianSec: round(percentile(perAttempt, 0.5)),
    p90Sec: round(percentile(perAttempt, 0.9)),
  };
};

export const warmbuildEstimate = (
  categories: ReturnType<typeof categoryTotals>,
  toWeek: (total: number) => number,
  benchmarks: ReadonlyArray<BenchmarkSpeedup>,
) => {
  const minutesOf = (category: StepCategory) =>
    toWeek((categories.find((entry) => entry.category === category)?.seconds ?? 0) / 60);
  const buildMinutes = minutesOf("build");
  const medians = benchmarks.map((benchmark) => benchmark.median);
  const savedAt = (speedup: number) => round(buildMinutes * (1 - 1 / speedup));
  return {
    buildMinutesPerWeek: round(buildMinutes),
    testMinutesPerWeek: round(minutesOf("test")),
    buildSavedMinutesPerWeek:
      medians.length === 0
        ? undefined
        : { low: savedAt(Math.min(...medians)), high: savedAt(Math.max(...medians)) },
    benchmarks,
  };
};
