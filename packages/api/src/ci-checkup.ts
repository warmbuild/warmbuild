import { prFeedback, warmbuildEstimate } from "./ci-checkup-feedback.ts";
import { paceOf, weekly } from "./ci-checkup-pace.ts";
import { round, seconds, share, sum } from "./ci-checkup-statistics.ts";
import {
  categoryTotals,
  failuresByCategory,
  slowestSteps,
  timedSteps,
} from "./ci-checkup-steps.ts";
import type { TimedStep } from "./ci-checkup-steps.ts";
import type { WorkflowStep } from "./step-category.ts";

export interface GitHubRun {
  readonly id: number;
  readonly name?: string | null;
  readonly path: string;
  readonly workflow_id: number;
  readonly event: string;
  readonly conclusion: string | null;
  readonly run_attempt?: number;
  readonly created_at: string;
  readonly head_sha?: string;
  readonly html_url?: string;
}

export interface GitHubStep {
  readonly name: string;
  readonly conclusion: string | null;
  readonly started_at?: string | null;
  readonly completed_at?: string | null;
}

export interface GitHubJob {
  readonly id: number;
  readonly run_id: number;
  readonly run_attempt?: number;
  readonly name: string;
  readonly labels: ReadonlyArray<string>;
  readonly runner_group_name?: string | null;
  readonly conclusion: string | null;
  readonly created_at?: string;
  readonly started_at?: string | null;
  readonly completed_at?: string | null;
  readonly steps?: ReadonlyArray<GitHubStep>;
}

export interface BenchmarkSpeedup {
  readonly project: string;
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

export interface CheckupInput {
  readonly repository: string;
  readonly isPrivate: boolean;
  readonly runs: ReadonlyArray<GitHubRun>;
  readonly jobs: ReadonlyArray<GitHubJob>;
  readonly workflowSteps?: Readonly<Record<string, ReadonlyArray<WorkflowStep>>>;
  readonly history?: ReadonlyArray<GitHubRun>;
  readonly benchmarks: ReadonlyArray<BenchmarkSpeedup>;
}

// From "Actions runner pricing" (checked 23 November 2026). Standard runners are free in public
// repositories; larger ones are billed there too.
export const PRICE_SOURCE = "https://docs.github.com/en/billing/reference/actions-runner-pricing";
export const MACOS_PRICES = { standard: 0.062, large: 0.077, xlarge: 0.102 } as const;

export const RUNNER_KINDS = ["standard", "large", "xlarge", "self-hosted"] as const;
export type RunnerKind = (typeof RUNNER_KINDS)[number];

const GITHUB_HOSTED_RUNNER_GROUP = "GitHub Actions";
const MAC_LABEL = /mac|xcode/i;
const XLARGE_LABEL = /-xlarge$/i;
const LARGE_LABEL = /-large$/i;
const SELF_HOSTED_LABEL = /^self-hosted$/i;
const HOSTED_MAC_LABEL = /^(macos-[\w.-]+|xcode-\d[\w.-]*)$/i;

export const isMacJob = (job: GitHubJob) => job.labels.some((label) => MAC_LABEL.test(label));

const groupOfAssignedRunner = (job: GitHubJob) => {
  const group = job.runner_group_name;
  return group === undefined || group === null || group === "" ? undefined : group;
};

const isSelfHosted = (job: GitHubJob) => {
  if (job.labels.some((label) => SELF_HOSTED_LABEL.test(label))) return true;
  const group = groupOfAssignedRunner(job);
  if (group !== undefined) return group !== GITHUB_HOSTED_RUNNER_GROUP;
  return !job.labels.some((label) => HOSTED_MAC_LABEL.test(label));
};

export const runnerKind = (job: GitHubJob): RunnerKind => {
  if (isSelfHosted(job)) return "self-hosted";
  if (job.labels.some((label) => XLARGE_LABEL.test(label))) return "xlarge";
  if (job.labels.some((label) => LARGE_LABEL.test(label))) return "large";
  return "standard";
};

const jobSeconds = (job: GitHubJob) => seconds(job.started_at, job.completed_at);

const billedMinutes = (job: GitHubJob) => Math.ceil(jobSeconds(job) / 60);

const jobCostUsd = (job: GitHubJob, isPrivate: boolean) => {
  const kind = runnerKind(job);
  if (kind === "self-hosted") return 0;
  if (kind === "standard" && !isPrivate) return 0;
  return billedMinutes(job) * MACOS_PRICES[kind];
};

const minutesSummary = (
  jobs: ReadonlyArray<GitHubJob>,
  isPrivate: boolean,
  sampledRuns: number,
  toWeek: (total: number) => number,
) => {
  const totalMinutes = sum(jobs.map(jobSeconds)) / 60;
  const cost = sum(jobs.map((job) => jobCostUsd(job, isPrivate)));
  const kinds = RUNNER_KINDS.map((kind) => {
    const group = jobs.filter((job) => runnerKind(job) === kind);
    return { kind, jobs: group.length, minutes: round(sum(group.map(jobSeconds)) / 60) };
  }).filter((entry) => entry.jobs > 0);
  return {
    total: round(totalMinutes),
    perRun: round(totalMinutes / sampledRuns, 1),
    perWeek: round(toWeek(totalMinutes)),
    billedPerWeek: round(toWeek(sum(jobs.map(billedMinutes)))),
    costPerWeekUsd: round(toWeek(cost), 2),
    runners: kinds,
  };
};

const reruns = (runs: ReadonlyArray<GitHubRun>) => {
  const reattempted = runs.filter((run) => (run.run_attempt ?? 1) > 1).length;
  return { runs: runs.length, reattempted, share: round(share(reattempted, runs.length), 3) };
};

const jobFailures = (jobs: ReadonlyArray<GitHubJob>, steps: ReadonlyArray<TimedStep>) => {
  const failed = jobs.filter((job) => job.conclusion === "failure").length;
  return {
    jobs: jobs.length,
    failedJobs: failed,
    rate: round(share(failed, jobs.length), 3),
    byCategory: failuresByCategory(steps),
  };
};

export type Checkup = ReturnType<typeof ciCheckup>;

export const ciCheckup = (input: CheckupInput) => {
  const runsById = new Map(input.runs.map((run) => [run.id, run]));
  const jobs = input.jobs.filter((job) => isMacJob(job) && runsById.has(job.run_id));
  const macRuns = input.runs.filter((run) => jobs.some((job) => job.run_id === run.id));
  if (macRuns.length === 0) return undefined;
  const pace = paceOf(input.history && input.history.length > 0 ? input.history : macRuns);
  const toWeek = (total: number) => weekly(total, macRuns.length, pace);
  const stepsOf = (job: GitHubJob) =>
    timedSteps(job, input.workflowSteps?.[runsById.get(job.run_id)?.path ?? ""] ?? []);
  const steps = jobs.flatMap(stepsOf);
  const categories = categoryTotals(steps, toWeek);
  const minutes = minutesSummary(jobs, input.isPrivate, macRuns.length, toWeek);
  return {
    repository: input.repository,
    isPrivate: input.isPrivate,
    pace: { ...pace, runsPerWeek: round(pace.runsPerWeek, 1) },
    runs: macRuns.length,
    workflows: [...new Set(macRuns.map((run) => run.name ?? run.path))],
    minutes,
    categories,
    slowestSteps: slowestSteps(steps),
    pullRequests: prFeedback(jobs, runsById),
    reruns: reruns(macRuns),
    failures: jobFailures(jobs, steps),
    warmbuild: warmbuildEstimate(categories, toWeek, input.benchmarks),
  };
};
