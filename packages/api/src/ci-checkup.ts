// The CI checkup: where a repository's macOS minutes on GitHub Actions go, from the REST API's
// runs and jobs (with steps). Pure: the page and the MCP tool fetch (ci-checkup-fetch.ts), this
// counts. Every figure is over the runs given, newest first, and says how many it rests on.
import { Array as Arr } from "effect";
import { CATEGORY_LABELS, commandFor, STEP_CATEGORIES, stepCategory } from "./step-category.ts";
import type { StepCategory, WorkflowStep } from "./step-category.ts";

/** The fields of GET /repos/{repo}/actions/runs the checkup reads. */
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

/** The fields of GET /repos/{repo}/actions/runs/{id}/jobs the checkup reads. */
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

/** A measured fresh-runner speedup (apps/web/ui/content/benchmarks.ts). */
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
  /** Jobs of every attempt of those runs. */
  readonly jobs: ReadonlyArray<GitHubJob>;
  /** Steps of each workflow file, by its path, to tell what a named step runs. */
  readonly workflowSteps?: Readonly<Record<string, ReadonlyArray<WorkflowStep>>>;
  /**
   * More runs of the same workflows (without jobs), to measure how often they run: the page reads
   * jobs for about 30 runs, but the runs list covers up to 200 for the same requests.
   */
  readonly history?: ReadonlyArray<GitHubRun>;
  readonly benchmarks: ReadonlyArray<BenchmarkSpeedup>;
}

// GitHub's per-minute prices for macOS runners, from "Actions runner pricing" on docs.github.com
// (checked 23 November 2026). Standard runners are free in public repositories; larger ones are
// billed there too.
export const PRICE_SOURCE = "https://docs.github.com/en/billing/reference/actions-runner-pricing";
export const MACOS_PRICES = { standard: 0.062, large: 0.077, xlarge: 0.102 } as const;

export const RUNNER_KINDS = ["standard", "large", "xlarge", "self-hosted"] as const;
export type RunnerKind = (typeof RUNNER_KINDS)[number];

/** How many slowest steps the checkup lists. */
const SLOWEST_STEPS = 10;
// Below a day the runs are a burst, not a pace: a week is projected from at least one day.
const MIN_WINDOW_DAYS = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;
const PULL_REQUEST_EVENTS = new Set(["pull_request", "pull_request_target"]);
// GitHub's hosted runners report this group; self-hosted and third-party runners report their own.
const HOSTED_GROUP = "GitHub Actions";
const MAC_LABEL = /mac|xcode/i;
const XLARGE_LABEL = /-xlarge$/i;
const LARGE_LABEL = /-large$/i;
const SELF_HOSTED_LABEL = /^self-hosted$/i;
// GitHub's macOS labels: macos-26, macos-latest-xlarge, xcode-27.
const HOSTED_LABEL = /^(macos-[\w.-]+|xcode-\d[\w.-]*)$/i;

// ---------- small numeric helpers

const seconds = (from?: string | null, to?: string | null) => {
  if (!from || !to) return 0;
  return Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);
};

const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

/** The nearest-rank percentile of a list; 0 for an empty one. */
export const percentile = (values: ReadonlyArray<number>, fraction: number) => {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((left, right) => left - right);
  const rank = Math.ceil(fraction * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? 0;
};

const round = (value: number, digits = 0) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

const share = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);

// ---------- runners

export const isMacJob = (job: GitHubJob) => job.labels.some((label) => MAC_LABEL.test(label));

/** GitHub's group when the job got a runner; empty for one cancelled before it got one. */
const knownGroup = (job: GitHubJob) => {
  const group = job.runner_group_name;
  return group === undefined || group === null || group === "" ? undefined : group;
};

const isSelfHosted = (job: GitHubJob) => {
  if (job.labels.some((label) => SELF_HOSTED_LABEL.test(label))) return true;
  const group = knownGroup(job);
  if (group !== undefined) return group !== HOSTED_GROUP;
  return !job.labels.some((label) => HOSTED_LABEL.test(label));
};

/** Hosted size from the label, or self-hosted (which includes third-party runner services). */
export const runnerKind = (job: GitHubJob): RunnerKind => {
  if (isSelfHosted(job)) return "self-hosted";
  if (job.labels.some((label) => XLARGE_LABEL.test(label))) return "xlarge";
  if (job.labels.some((label) => LARGE_LABEL.test(label))) return "large";
  return "standard";
};

const jobSeconds = (job: GitHubJob) => seconds(job.started_at, job.completed_at);

/** GitHub bills each job rounded up to a whole minute. */
const billedMinutes = (job: GitHubJob) => Math.ceil(jobSeconds(job) / 60);

/** What GitHub charges for a job in this repository, in USD. */
const jobCost = (job: GitHubJob, isPrivate: boolean) => {
  const kind = runnerKind(job);
  if (kind === "self-hosted") return 0;
  if (kind === "standard" && !isPrivate) return 0;
  return billedMinutes(job) * MACOS_PRICES[kind];
};

// ---------- the window the runs cover

const jobStart = (job: GitHubJob) => job.created_at ?? job.started_at ?? undefined;

/** How often the workflows run: runs a week over the span the runs cover. */
const paceOf = (runs: ReadonlyArray<GitHubRun>) => {
  const times = runs.map((run) => Date.parse(run.created_at));
  const from = Math.min(...times);
  const to = Math.max(...times);
  const days = (to - from) / DAY_MS;
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    days: round(days, 1),
    runs: runs.length,
    runsPerWeek: (runs.length * WEEK_DAYS) / Math.max(days, MIN_WINDOW_DAYS),
  };
};

type Pace = ReturnType<typeof paceOf>;

/** A total over the sampled runs, as a week at the measured pace. */
const weekly = (total: number, sampledRuns: number, pace: Pace) =>
  sampledRuns === 0 ? 0 : (total / sampledRuns) * pace.runsPerWeek;

// ---------- steps

interface TimedStep {
  readonly name: string;
  readonly category: StepCategory;
  readonly seconds: number;
  readonly failed: boolean;
}

const runWorkflowPath = (runs: ReadonlyMap<number, GitHubRun>, job: GitHubJob) =>
  runs.get(job.run_id)?.path;

const timedSteps = (
  job: GitHubJob,
  workflow: ReadonlyArray<WorkflowStep>,
): ReadonlyArray<TimedStep> =>
  (job.steps ?? [])
    .filter((step) => step.conclusion !== "skipped" && step.started_at && step.completed_at)
    .map((step) => ({
      name: step.name,
      category: stepCategory(step.name, commandFor(workflow, step.name)),
      seconds: seconds(step.started_at, step.completed_at),
      failed: step.conclusion === "failure",
    }));

const categoryTotals = (steps: ReadonlyArray<TimedStep>, toWeek: (total: number) => number) => {
  const total = sum(steps.map((step) => step.seconds));
  return STEP_CATEGORIES.map((category) => {
    const categorySeconds = sum(
      steps.filter((step) => step.category === category).map((step) => step.seconds),
    );
    return {
      category,
      label: CATEGORY_LABELS[category],
      seconds: round(categorySeconds),
      minutesPerWeek: round(toWeek(categorySeconds / 60)),
      share: round(share(categorySeconds, total), 3),
    };
  }).filter((entry) => entry.seconds > 0);
};

const slowestSteps = (steps: ReadonlyArray<TimedStep>) =>
  Object.entries(Arr.groupBy(steps, (step) => step.name))
    .map(([name, group]) => {
      const durations = group.map((step) => step.seconds);
      return {
        name,
        category: group[0].category,
        runs: group.length,
        medianSec: round(percentile(durations, 0.5)),
        p90Sec: round(percentile(durations, 0.9)),
      };
    })
    .toSorted((left, right) => right.medianSec - left.medianSec)
    .slice(0, SLOWEST_STEPS);

const failuresByCategory = (steps: ReadonlyArray<TimedStep>) =>
  STEP_CATEGORIES.map((category) => {
    const ran = steps.filter((step) => step.category === category);
    const failed = ran.filter((step) => step.failed).length;
    return { category, label: CATEGORY_LABELS[category], failed, ran: ran.length };
  })
    .filter((entry) => entry.failed > 0)
    .map((entry) => ({ ...entry, rate: round(share(entry.failed, entry.ran), 3) }));

// ---------- pull requests

const attemptKey = (job: GitHubJob) => `${job.run_id}#${job.run_attempt ?? 1}`;

/** Queued to finished, for the slowest macOS job of each attempt of a pull request run. */
const prFeedback = (jobs: ReadonlyArray<GitHubJob>, runs: ReadonlyMap<number, GitHubRun>) => {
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

// ---------- what Warmbuild would change

/** Build minutes a week, and what the bench's medians would leave of them; tests stay unknown. */
const warmbuildEstimate = (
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

// ---------- the checkup

const minutesSummary = (
  jobs: ReadonlyArray<GitHubJob>,
  isPrivate: boolean,
  sampledRuns: number,
  toWeek: (total: number) => number,
) => {
  const totalMinutes = sum(jobs.map(jobSeconds)) / 60;
  const cost = sum(jobs.map((job) => jobCost(job, isPrivate)));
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

/** The checkup of the given runs' macOS jobs; `undefined` when none of them ran on macOS. */
export const ciCheckup = (input: CheckupInput) => {
  const runsById = new Map(input.runs.map((run) => [run.id, run]));
  const jobs = input.jobs.filter((job) => isMacJob(job) && runsById.has(job.run_id));
  const macRuns = input.runs.filter((run) => jobs.some((job) => job.run_id === run.id));
  if (macRuns.length === 0) return undefined;
  const pace = paceOf(input.history && input.history.length > 0 ? input.history : macRuns);
  const toWeek = (total: number) => weekly(total, macRuns.length, pace);
  const stepsOf = (job: GitHubJob) =>
    timedSteps(job, input.workflowSteps?.[runWorkflowPath(runsById, job) ?? ""] ?? []);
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
