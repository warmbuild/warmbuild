import { TestResult } from "@warmbuild/api/cache-api";
import { Schema } from "effect";

export const STEP_PLAN_VERSION = 1;

export const STEP_CONFIGURATION = "step";

export const StepPlan = Schema.Struct({
  version: Schema.Number,
  createdAt: Schema.Number,
  name: Schema.String,
  key: Schema.String,
  off: Schema.NullOr(Schema.String),
  reused: Schema.NullOr(TestResult),
  status: Schema.Literals(["planned", "passed", "failed"]),
  durationMs: Schema.Number,
});
export type StepPlan = typeof StepPlan.Type;

export interface StepDecisionInput {
  readonly name: string;
  readonly key: string;
  readonly found: ReadonlyArray<TestResult>;
  readonly off: string | null;
  readonly now: number;
}

export const stepPlan = (input: StepDecisionInput): StepPlan => {
  const match = input.found.find((result) => result.key === input.key);
  return {
    version: STEP_PLAN_VERSION,
    createdAt: input.now,
    name: input.name,
    key: input.key,
    off: input.off,
    reused: input.off ? null : (match ?? null),
    status: "planned",
    durationMs: 0,
  };
};

export const recorded = (plan: StepPlan, exitCode: number, durationMs: number): StepPlan => ({
  ...plan,
  status: exitCode === 0 ? "passed" : "failed",
  durationMs: Math.max(0, Math.round(durationMs)),
});

const short = (sha: string) => sha.slice(0, 7);
const MS_PER_SECOND = 1000;

export const stepNote = (plan: StepPlan): string => {
  const keyText = `key ${short(plan.key)}`;
  if (plan.off) return `${plan.name}: runs (${plan.off}; ${keyText})`;
  const from = plan.reused;
  if (!from) return `${plan.name}: runs (no earlier pass with ${keyText}; recorded if it passes)`;
  const took = Math.round(from.durationMs / MS_PER_SECOND);
  return (
    `${plan.name}: skipped: its inputs (${keyText}) passed in run ${from.runId} ` +
    `(commit ${short(from.sha)}, ${took} s)`
  );
};

export const noKeyMarkdown = (name: string, why: string): string =>
  `**Step cache:** ${name} runs: no key (${why}).\n`;

export const stepMarkdown = (plan: StepPlan, repository: string): string => {
  const from = plan.reused;
  if (!from) return `**Step cache:** ${stepNote(plan)}.\n`;
  const run = `[${from.runId}](https://github.com/${repository}/actions/runs/${from.runId})`;
  const took = Math.round(from.durationMs / MS_PER_SECOND);
  return (
    `**Step cache:** ${plan.name} skipped: its inputs passed in run ${run} ` +
    `(commit ${short(from.sha)}, ${took} s).\n`
  );
};
