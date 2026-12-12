import {
  buildsInAction,
  changes,
  planWorkflows,
  type JobPlan,
  type WorkflowFile,
  type WorkflowPlan,
} from "../workflow/setup.ts";
export const CHECKUP_ACTION_REF = "warmbuild/action@v1";

const LOCAL_REUSABLE_WORKFLOW_CALL = /^\s*uses:\s*["']?\.\/(\.github\/workflows\/[^\s"'@]+)/gm;

export interface ChangeInput {
  readonly repository: string;
  readonly defaultBranch: string;
  readonly workflows: ReadonlyArray<WorkflowFile>;
  readonly missing: ReadonlyArray<string>;
  readonly callees: ReadonlyArray<WorkflowFile>;
  readonly actions: ReadonlyArray<WorkflowFile>;
  readonly selfHostedJobs: number;
}

export interface FileChange {
  readonly path: string;
  readonly text: string;
  readonly patch: string;
  readonly added: ReadonlyArray<number>;
  readonly editUrl: string;
  readonly jobs: ReadonlyArray<JobPlan>;
}

export interface CheckupChange {
  readonly actionRef: string;
  readonly defaultBranch: string;
  readonly files: ReadonlyArray<FileChange>;
  readonly unknowns: ReadonlyArray<string>;
}
export const localCallees = (files: ReadonlyArray<WorkflowFile>): ReadonlyArray<string> => {
  const calls = files.flatMap((file) =>
    [...file.text.matchAll(LOCAL_REUSABLE_WORKFLOW_CALL)].map((m) => m[1]!),
  );
  const known = new Set(files.map((file) => file.path));
  return [...new Set(calls)].filter((path) => !known.has(path));
};

const editUrl = (input: ChangeInput, path: string) =>
  `https://github.com/${input.repository}/edit/${input.defaultBranch}/${path}`;

const fileChange = (input: ChangeInput, plan: WorkflowPlan): FileChange => ({
  path: plan.path,
  text: plan.text,
  patch: plan.patch,
  added: plan.added,
  editUrl: editUrl(input, plan.path),
  jobs: plan.jobs,
});

const quoted = (paths: ReadonlyArray<string>) => paths.map((path) => `\`${path}\``).join(", ");

const noBuildStep = (plans: ReadonlyArray<WorkflowPlan>, macPaths: ReadonlySet<string>) =>
  plans.filter((plan) => macPaths.has(plan.path) && !plan.error && plan.jobs.length === 0);

const selfHostedNote = (input: ChangeInput) =>
  input.selfHostedJobs > 0
    ? [
        `${input.selfHostedJobs} macOS jobs ran on self-hosted or third-party runners, which ` +
          "the checkup cannot see into: the Action needs Xcode 26 or later there, and a " +
          "machine that keeps DerivedData between jobs already starts partly warm.",
      ]
    : [];

const noBuildStepNote = (silent: ReadonlyArray<WorkflowPlan>) =>
  silent.length > 0
    ? [
        `${quoted(silent.map((p) => p.path))} ran on macOS without an \`xcodebuild\`, ` +
          `fastlane or Tuist step, so the change leaves ${silent.length === 1 ? "it" : "them"} ` +
          "alone. If a script there builds the app " +
          "(`make`, a shell script), add the step before that script by hand.",
      ]
    : [];

const missingNote = (input: ChangeInput) =>
  input.missing.length > 0
    ? [
        `${quoted(input.missing)} ran on macOS but is not on \`${input.defaultBranch}\` ` +
          "(renamed or deleted), so it is left out.",
      ]
    : [];

const unparsedNote = (unparsed: ReadonlyArray<WorkflowPlan>) =>
  unparsed.length > 0
    ? [`${quoted(unparsed.map((p) => p.path))} could not be read as YAML, so it is left out.`]
    : [];

const manualNote = (manual: ReadonlyArray<JobPlan>) =>
  manual.length > 0
    ? ["Some jobs need the step added by hand; their notes say where and why."]
    : [];

const unknownsOf = (
  input: ChangeInput,
  plans: ReadonlyArray<WorkflowPlan>,
): ReadonlyArray<string> => {
  const macPaths = new Set(input.workflows.map((file) => file.path));
  const unparsed = plans.filter((plan) => plan.error !== undefined);
  const silent = noBuildStep(plans, macPaths);
  const manual = plans.flatMap((plan) =>
    plan.jobs.filter((job) => job.status === "manual" || job.status === "remote-call"),
  );
  return [
    ...selfHostedNote(input),
    ...noBuildStepNote(silent),
    ...missingNote(input),
    ...unparsedNote(unparsed),
    ...manualNote(manual),
  ];
};

export const checkupChange = (input: ChangeInput): CheckupChange => {
  const buildingActions = new Set(
    input.actions.filter((action) => buildsInAction(action.text)).map((action) => action.path),
  );
  const plans = planWorkflows([...input.workflows, ...input.callees], {
    actionRef: CHECKUP_ACTION_REF,
    buildingActions,
  });
  return {
    actionRef: CHECKUP_ACTION_REF,
    defaultBranch: input.defaultBranch,
    files: plans
      .filter((plan) => changes(plan) || plan.jobs.length > 0)
      .map((plan) => fileChange(input, plan)),
    unknowns: unknownsOf(input, plans),
  };
};
