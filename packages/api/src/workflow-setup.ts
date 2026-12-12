import { isMap, isSeq, parseDocument, type YAMLMap } from "yaml";
import { addedLines, unifiedDiff } from "./unified-diff.ts";
import type { Context } from "./workflow-context.ts";
import { planJob } from "./workflow-jobs.ts";
import {
  buildsWithXcode,
  isBuildStep,
  isWarmbuildStep,
  localActionOf,
  NO_ACTIONS,
} from "./workflow-steps.ts";
import { applyEdits, columnOf, startOf } from "./workflow-text-edits.ts";
import { triggerOutcome } from "./workflow-triggers.ts";
import { isReusable, jobsOf, mapOf, nodeOf, stepsOf, valueOf } from "./workflow-yaml.ts";

// The file is edited as text, never re-serialised, so its comments, quoting and layout stay as
// they are and the diff shows only the added lines.

export interface WorkflowFile {
  readonly path: string;
  readonly text: string;
}

export type JobStatus = "add" | "set-up" | "calls" | "remote-call" | "manual";

export interface JobPlan {
  readonly job: string;
  readonly status: JobStatus;
  readonly notes: ReadonlyArray<string>;
}

export interface WorkflowPlan {
  readonly path: string;
  readonly jobs: ReadonlyArray<JobPlan>;
  readonly notes: ReadonlyArray<string>;
  readonly text: string;
  readonly added: ReadonlyArray<number>;
  readonly patch: string;
  readonly error?: string;
}

export interface PlanOptions {
  readonly actionRef: string;
  readonly buildingActions?: ReadonlySet<string>;
}

const DEFAULT_INDENT = 2;

export const buildsInAction = (text: string): boolean => {
  const root = mapOf(parseDocument(text).contents);
  const runs = root ? mapOf(valueOf(root, "runs")) : undefined;
  const steps = runs ? valueOf(runs, "steps") : undefined;
  if (!isSeq(steps)) return false;
  return steps.items.some((step) => isMap(step) && isBuildStep(step, NO_ACTIONS));
};

export const localActions = (text: string): ReadonlyArray<string> => {
  const root = mapOf(parseDocument(text).contents);
  if (!root) return [];
  const used = jobsOf(root).flatMap((job) => stepsOf(job).flatMap((s) => localActionOf(s) ?? []));
  return [...new Set(used)];
};

export const runsWarmbuild = (text: string): boolean => {
  const root = mapOf(parseDocument(text).contents);
  if (!root) return false;
  return jobsOf(root).some((job) => stepsOf(job).some(isWarmbuildStep));
};

const indentOf = (text: string, root: YAMLMap): number => {
  const job = jobsOf(root)[0];
  const firstKey = nodeOf(job?.map.items[0]?.key);
  if (!job || !firstKey) return DEFAULT_INDENT;
  const step = columnOf(text, startOf(firstKey)) - columnOf(text, startOf(job.key));
  return step > 0 ? step : DEFAULT_INDENT;
};

const unchanged = (
  file: WorkflowFile,
  jobs: ReadonlyArray<JobPlan>,
  notes: ReadonlyArray<string>,
  error?: string,
): WorkflowPlan => ({
  path: file.path,
  jobs,
  notes,
  text: file.text,
  added: [],
  patch: "",
  ...(error === undefined ? {} : { error }),
});

interface Parsed {
  readonly file: WorkflowFile;
  readonly root: YAMLMap | undefined;
  readonly error?: string;
}

const firstLine = (message: string) => message.split("\n")[0] ?? message;

const parse = (file: WorkflowFile): Parsed => {
  const document = parseDocument(file.text);
  const error = document.errors[0]?.message;
  if (error !== undefined) return { file, root: undefined, error: firstLine(error) };
  return { file, root: mapOf(document.contents) };
};

const planParsed = (
  parsed: Parsed,
  options: PlanOptions,
  xcodeCallees: ReadonlySet<string>,
): WorkflowPlan => {
  if (!parsed.root) return unchanged(parsed.file, [], [], parsed.error);
  const text = parsed.file.text;
  const context: Context = {
    text,
    root: parsed.root,
    indent: indentOf(text, parsed.root),
    options,
    xcodeCallees,
  };
  const outcomes = jobsOf(parsed.root).flatMap((job) => planJob(job, context) ?? []);
  const jobs = outcomes.map((job) => job.plan);
  const trigger = triggerOutcome(context, jobs);
  const after = applyEdits(text, [...outcomes.flatMap((job) => job.edits), ...trigger.edits]);
  if (after === text) return unchanged(parsed.file, jobs, trigger.notes);
  return {
    path: parsed.file.path,
    jobs,
    notes: trigger.notes,
    text: after,
    added: addedLines(text, after),
    patch: unifiedDiff(parsed.file.path, text, after),
  };
};

const isXcodeCallee = (parsed: Parsed, building: ReadonlySet<string>) =>
  parsed.root !== undefined &&
  isReusable(parsed.root) &&
  jobsOf(parsed.root).some((job) => buildsWithXcode(job, building));

export const planWorkflow = (file: WorkflowFile, options: PlanOptions): WorkflowPlan =>
  planWorkflows([file], options)[0]!;

export const planWorkflows = (
  files: ReadonlyArray<WorkflowFile>,
  options: PlanOptions,
): ReadonlyArray<WorkflowPlan> => {
  const parsed = files.map(parse);
  const building = options.buildingActions ?? NO_ACTIONS;
  const xcodeCallees = new Set(
    parsed.filter((entry) => isXcodeCallee(entry, building)).map((entry) => entry.file.path),
  );
  return parsed.map((entry) => planParsed(entry, options, xcodeCallees));
};

export const changes = (plan: WorkflowPlan) => plan.patch !== "";

export const NEW_WORKFLOW_PATH = ".github/workflows/build.yml";

export const newWorkflow = (
  options: PlanOptions & { readonly defaultBranch: string },
) => `name: Build
on:
  push:
    branches: [${options.defaultBranch}]
  pull_request:
  workflow_dispatch:
permissions:
  id-token: write
  contents: read
jobs:
  build:
    runs-on: macos-26
    steps:
      - uses: actions/checkout@v5
      - uses: ${options.actionRef}
      - run: xcodebuild build -scheme App -destination 'generic/platform=iOS Simulator'
`;
