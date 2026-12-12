import { Array as Arr } from "effect";
import type { GitHubJob } from "./ci-checkup.ts";
import { percentile, round, seconds, share, sum } from "./ci-checkup-statistics.ts";
import { CATEGORY_LABELS, commandFor, STEP_CATEGORIES, stepCategory } from "./step-category.ts";
import type { StepCategory, WorkflowStep } from "./step-category.ts";

const SLOWEST_STEPS_LISTED = 10;

export interface TimedStep {
  readonly name: string;
  readonly category: StepCategory;
  readonly seconds: number;
  readonly failed: boolean;
}

export const timedSteps = (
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

export const categoryTotals = (
  steps: ReadonlyArray<TimedStep>,
  toWeek: (total: number) => number,
) => {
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

export const slowestSteps = (steps: ReadonlyArray<TimedStep>) =>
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
    .slice(0, SLOWEST_STEPS_LISTED);

export const failuresByCategory = (steps: ReadonlyArray<TimedStep>) =>
  STEP_CATEGORIES.map((category) => {
    const ran = steps.filter((step) => step.category === category);
    const failed = ran.filter((step) => step.failed).length;
    return { category, label: CATEGORY_LABELS[category], failed, ran: ran.length };
  })
    .filter((entry) => entry.failed > 0)
    .map((entry) => ({ ...entry, rate: round(share(entry.failed, entry.ran), 3) }));
