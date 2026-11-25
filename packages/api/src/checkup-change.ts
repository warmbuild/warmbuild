// The change a CI checkup ends with: the Warmbuild step and `id-token: write` in the workflows
// that ran on macOS, as a diff of their real files on the default branch. The planner is the
// setup page's (workflow-setup.ts); this module picks the files, and says what the checkup cannot
// know from the outside instead of guessing it.
import {
  buildsInAction,
  changes,
  planWorkflows,
  type JobPlan,
  type WorkflowFile,
  type WorkflowPlan,
} from "./workflow-setup.ts";

/** The step the checkup proposes: the major version, so the repository gets fixes. */
export const CHECKUP_ACTION_REF = "warmbuild/action@v1";

// `uses: ./.github/workflows/build.yml` in a job: a reusable workflow of the same repository.
const LOCAL_CALL = /^\s*uses:\s*["']?\.\/(\.github\/workflows\/[^\s"'@]+)/gm;

export interface ChangeInput {
  readonly repository: string;
  readonly defaultBranch: string;
  /** The workflows that ran on macOS, as their files on the default branch. */
  readonly workflows: ReadonlyArray<WorkflowFile>;
  /** Paths of macOS workflows whose file the default branch does not have (renamed, deleted). */
  readonly missing: ReadonlyArray<string>;
  /** Local reusable workflows those files call, read so a caller's permissions can be planned. */
  readonly callees: ReadonlyArray<WorkflowFile>;
  /** Local actions the files use, by `uses:` (`./.github/actions/x`), with their action.yml. */
  readonly actions: ReadonlyArray<WorkflowFile>;
  /** macOS jobs of the sampled runs on self-hosted or third-party runners. */
  readonly selfHostedJobs: number;
}

export interface FileChange {
  readonly path: string;
  /** The file after the change. */
  readonly text: string;
  /** A `git apply`-able patch; "" when the file needs no edit (its jobs' notes say why). */
  readonly patch: string;
  /** 1-based lines of `text` that are new or changed. */
  readonly added: ReadonlyArray<number>;
  /** GitHub's web editor for the file on the default branch. */
  readonly editUrl: string;
  readonly jobs: ReadonlyArray<JobPlan>;
}

export interface CheckupChange {
  readonly actionRef: string;
  readonly defaultBranch: string;
  readonly files: ReadonlyArray<FileChange>;
  /** What the change does not cover, or cannot know, in sentences; inline `code` in backticks. */
  readonly unknowns: ReadonlyArray<string>;
}

/** The local reusable workflows a set of files calls; a path each, in order of first call. */
export const localCallees = (files: ReadonlyArray<WorkflowFile>): ReadonlyArray<string> => {
  const calls = files.flatMap((file) => [...file.text.matchAll(LOCAL_CALL)].map((m) => m[1]!));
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

// A macOS workflow whose file has no xcodebuild, fastlane or Tuist step the planner recognises.
const noBuildStep = (plans: ReadonlyArray<WorkflowPlan>, macPaths: ReadonlySet<string>) =>
  plans.filter((plan) => macPaths.has(plan.path) && !plan.error && plan.jobs.length === 0);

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
    ...(input.selfHostedJobs > 0
      ? [
          `${input.selfHostedJobs} macOS jobs ran on self-hosted or third-party runners, which ` +
            "the checkup cannot see into: the Action needs Xcode 26 or later there, and a " +
            "machine that keeps DerivedData between jobs already starts partly warm.",
        ]
      : []),
    ...(silent.length > 0
      ? [
          `${quoted(silent.map((p) => p.path))} ran on macOS without an \`xcodebuild\`, ` +
            `fastlane or Tuist step, so the change leaves ${silent.length === 1 ? "it" : "them"} ` +
            "alone. If a script there builds the app " +
            "(`make`, a shell script), add the step before that script by hand.",
        ]
      : []),
    ...(input.missing.length > 0
      ? [
          `${quoted(input.missing)} ran on macOS but is not on \`${input.defaultBranch}\` ` +
            "(renamed or deleted), so it is left out.",
        ]
      : []),
    ...(unparsed.length > 0
      ? [`${quoted(unparsed.map((p) => p.path))} could not be read as YAML, so it is left out.`]
      : []),
    ...(manual.length > 0
      ? ["Some jobs need the step added by hand; their notes say where and why."]
      : []),
  ];
};

/** The change for the workflows that ran on macOS, and what it does not cover. */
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
    // Files to edit, and files whose jobs need a word (already set up, or edited by hand).
    files: plans
      .filter((plan) => changes(plan) || plan.jobs.length > 0)
      .map((plan) => fileChange(input, plan)),
    unknowns: unknownsOf(input, plans),
  };
};
