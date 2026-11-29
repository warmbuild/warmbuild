import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type Node,
  type Pair,
  type YAMLMap,
} from "yaml";
import { addedLines, unifiedDiff } from "./unified-diff.ts";

// Plans the change that puts the Warmbuild Action into a repository's GitHub workflows: in every
// job that builds with Xcode on macOS, one step before the build (after the checkout and any Xcode
// selection, since the Action reads which Xcode is selected), and `id-token: write` so the Action
// can sign in with the job's OIDC token. The workflow also gets a `workflow_dispatch` trigger, so
// the dashboard's "Fill the cache now" can start it on the default branch. The file is edited as text, never re-serialised, so its
// comments, quoting and layout stay as they are and the diff shows only the added lines.

export interface WorkflowFile {
  // Relative to the repository root, e.g. `.github/workflows/ios.yml`.
  readonly path: string;
  readonly text: string;
}

export type JobStatus =
  // The step goes in.
  | "add"
  // The job already runs the Action; at most its permissions change.
  | "set-up"
  // The job calls a reusable workflow of this repository that builds with Xcode: it needs
  // `id-token: write` too, because a called workflow gets no more than its caller grants.
  | "calls"
  // The job calls a reusable workflow in another repository: set the Action up there.
  | "remote-call"
  // The job builds with Xcode, but its shape is one the planner does not edit.
  | "manual";

export interface JobPlan {
  readonly job: string;
  readonly status: JobStatus;
  // What a reader should know about this job's change, in sentences; inline `code` in backticks.
  readonly notes: ReadonlyArray<string>;
}

export interface WorkflowPlan {
  readonly path: string;
  // Only the jobs that build with Xcode, or call a workflow that does.
  readonly jobs: ReadonlyArray<JobPlan>;
  // What a reader should know about the workflow as a whole: its triggers.
  readonly notes: ReadonlyArray<string>;
  // The file after the change; the input when nothing changes.
  readonly text: string;
  // 1-based lines of `text` that are new or changed.
  readonly added: ReadonlyArray<number>;
  // A `git apply`-able patch; "" when nothing changes.
  readonly patch: string;
  // Set when the file is not valid YAML; nothing else is planned then.
  readonly error?: string;
}

export interface PlanOptions {
  // The step's `uses:`, e.g. `warmbuild/action@v1`.
  readonly actionRef: string;
  // Local actions (`./.github/actions/build`) whose own steps build with Xcode: a step that uses
  // one is a build step. The caller reads their action.yml; see `buildsInAction`.
  readonly buildingActions?: ReadonlySet<string>;
}

// Commands that run an Xcode build in a `run:` step: xcodebuild itself (also through xcrun,
// xcpretty or xcbeautify pipes), fastlane lanes (gym, scan and match all start xcodebuild), and
// Tuist's build commands. `swift build` is left out: the Action configures xcodebuild only.
const BUILD_COMMAND = /\bxcodebuild\b|\bfastlane\s+[a-z]|\btuist\s+(build|test|xcodebuild)\b/i;
// Marketplace actions that run xcodebuild or fastlane for the job.
const BUILD_ACTION =
  /^(maierj\/fastlane-action|mxcl\/xcodebuild|sersoft-gmbh\/xcodebuild-action|yukiarrr\/ios-build-action)@/i;
// Steps the Action must come after: the checkout it maps paths of, and the steps that choose the
// Xcode it reads the version of.
const SETUP_ACTION = /^(actions\/checkout|maxim-lobanov\/setup-xcode)@/i;
const SETUP_COMMAND = /\bxcode-select\s+(-s|--switch)\b|\bDEVELOPER_DIR=/;
const WARMBUILD_ACTION = /^warmbuild\/action@/i;
// A runner label or matrix value that is a Mac: `macos-15`, `macos-latest`, `[self-hosted, macOS]`,
// and the labels teams give their own or larger Macs after Xcode (`xcode-27`, `self-xcode160`).
const MAC_LABEL = /macos|xcode/i;
// A step's `uses:` of a local action, without a ref: `./.github/actions/build`.
const LOCAL_ACTION = /^\.\/[^@\s]+$/;
const LOCAL_WORKFLOW = /^\.\/(\.github\/workflows\/[^@]+)$/;
const REMOTE_WORKFLOW = /^[^./][^/]*\/[^/]+\/\.github\/workflows\/.+@/;
// Two spaces when the file does not show its own indentation step.
const DEFAULT_INDENT = 2;
const MAC_GUARD = "runner.os == 'macOS'";

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  // Edits with the same key are one edit (the workflow's own permissions, wanted by every job).
  readonly key?: string;
}

interface JobOutcome {
  readonly plan: JobPlan;
  readonly edits: ReadonlyArray<Edit>;
}

interface Context {
  readonly text: string;
  readonly root: YAMLMap;
  readonly indent: number;
  readonly options: PlanOptions;
  // Local reusable workflows (`.github/workflows/x.yml`) that build with Xcode.
  readonly xcodeCallees: ReadonlySet<string>;
}

interface Job {
  readonly id: string;
  readonly key: Node;
  readonly map: YAMLMap;
}

// ---- Reading the YAML tree ----

const pairOf = (map: YAMLMap, key: string): Pair | undefined =>
  map.items.find((pair) => isScalar(pair.key) && pair.key.value === key);

const nodeOf = (value: unknown): Node | undefined => (isNode(value) ? value : undefined);

const valueOf = (map: YAMLMap, key: string): Node | undefined => nodeOf(pairOf(map, key)?.value);

// A key and its value, where new lines can go below.
interface Anchor {
  readonly key: Node;
  readonly value: Node | undefined;
}

const anchorOf = (map: YAMLMap, name: string): Anchor | undefined => {
  const pair = pairOf(map, name);
  const key = nodeOf(pair?.key);
  return key ? { key, value: nodeOf(pair?.value) } : undefined;
};

const stringOf = (node: unknown): string | undefined => {
  if (!isScalar(node)) return undefined;
  if (typeof node.value === "string" || typeof node.value === "number") return String(node.value);
  return undefined;
};

const mapOf = (node: unknown): YAMLMap | undefined => (isMap(node) ? node : undefined);

// Every string in a node and below it: the labels of a `runs-on`, the values of a matrix axis.
const stringsIn = (node: unknown): ReadonlyArray<string> => {
  const single = stringOf(node);
  if (single !== undefined) return [single];
  if (isSeq(node)) return node.items.flatMap(stringsIn);
  if (isMap(node)) return node.items.flatMap((pair) => stringsIn(pair.value));
  return [];
};

const jobsOf = (root: YAMLMap): ReadonlyArray<Job> => {
  const jobs = mapOf(valueOf(root, "jobs"));
  if (!jobs) return [];
  return jobs.items.flatMap((pair) => {
    const id = stringOf(pair.key);
    const key = nodeOf(pair.key);
    const map = mapOf(pair.value);
    return id !== undefined && key && map ? [{ id, key, map }] : [];
  });
};

const stepsOf = (job: Job): ReadonlyArray<YAMLMap> => {
  const steps = valueOf(job.map, "steps");
  return isSeq(steps) ? steps.items.flatMap((step) => (isMap(step) ? [step] : [])) : [];
};

const usesOf = (step: YAMLMap) => stringOf(valueOf(step, "uses")) ?? "";
const runOf = (step: YAMLMap) => stringOf(valueOf(step, "run")) ?? "";

const NO_ACTIONS: ReadonlySet<string> = new Set();

const localActionOf = (step: YAMLMap) => {
  const uses = usesOf(step).replace(/\/$/, "");
  return LOCAL_ACTION.test(uses) ? uses : undefined;
};

const isBuildStep = (step: YAMLMap, building: ReadonlySet<string>) =>
  BUILD_COMMAND.test(runOf(step)) ||
  BUILD_ACTION.test(usesOf(step)) ||
  building.has(localActionOf(step) ?? "");

/** Whether a composite action's file (its action.yml) runs an Xcode build in its steps. */
export const buildsInAction = (text: string): boolean => {
  const root = mapOf(parseDocument(text).contents);
  const runs = root ? mapOf(valueOf(root, "runs")) : undefined;
  const steps = runs ? valueOf(runs, "steps") : undefined;
  if (!isSeq(steps)) return false;
  return steps.items.some((step) => isMap(step) && isBuildStep(step, NO_ACTIONS));
};

/** The local actions a workflow's steps use, as `uses:` gives them (`./.github/actions/x`). */
export const localActions = (text: string): ReadonlyArray<string> => {
  const root = mapOf(parseDocument(text).contents);
  if (!root) return [];
  const used = jobsOf(root).flatMap((job) => stepsOf(job).flatMap((s) => localActionOf(s) ?? []));
  return [...new Set(used)];
};
const isSetupStep = (step: YAMLMap) =>
  SETUP_ACTION.test(usesOf(step)) || SETUP_COMMAND.test(runOf(step));
const isWarmbuildStep = (step: YAMLMap) => WARMBUILD_ACTION.test(usesOf(step));

/** Whether a workflow file has a job that runs the Warmbuild Action. */
export const runsWarmbuild = (text: string): boolean => {
  const root = mapOf(parseDocument(text).contents);
  if (!root) return false;
  return jobsOf(root).some((job) => stepsOf(job).some(isWarmbuildStep));
};

const triggersOf = (root: YAMLMap): ReadonlyArray<string> => {
  const on = valueOf(root, "on");
  if (isMap(on)) return on.items.flatMap((pair) => stringsIn(pair.key));
  return stringsIn(on);
};

const isReusable = (root: YAMLMap) => triggersOf(root).includes("workflow_call");

// The trigger that lets the dashboard start the workflow (GitHub's workflow dispatch API).
const DISPATCH = "workflow_dispatch";
// The events whose runs on the default branch may write the cache (the cache API's WRITE_EVENTS,
// less workflow_dispatch: a dispatch is started by hand, so it is no steady writer).
const WRITING_EVENTS: ReadonlySet<string> = new Set(["push", "schedule", "merge_group"]);

// ---- Which runner a job gets ----

type Runner = "mac" | "mixed" | "other" | "unknown";

const matrixOf = (job: Job): YAMLMap | undefined => {
  const strategy = mapOf(valueOf(job.map, "strategy"));
  return strategy ? mapOf(valueOf(strategy, "matrix")) : undefined;
};

// The values a `${{ matrix.axis }}` in `runs-on` can take: the axis and its `include` entries.
const matrixAxisValues = (job: Job, axis: string): ReadonlyArray<string> => {
  const matrix = matrixOf(job);
  if (!matrix) return [];
  const includes = valueOf(matrix, "include");
  const included = isSeq(includes)
    ? includes.items.flatMap((entry) => (isMap(entry) ? stringsIn(valueOf(entry, axis)) : []))
    : [];
  return [...stringsIn(valueOf(matrix, axis)), ...included];
};

const RUNS_ON_MATRIX = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/;

const runsOnMatrixAxis = (job: Job) =>
  RUNS_ON_MATRIX.exec(stringOf(valueOf(job.map, "runs-on"))?.trim() ?? "")?.[1];

// Matrix values are alternatives: some combinations may run on a Mac and others not.
const matrixRunner = (values: ReadonlyArray<string>): Runner => {
  if (values.length === 0) return "unknown";
  const macs = values.filter((value) => MAC_LABEL.test(value)).length;
  if (macs === values.length) return "mac";
  return macs > 0 ? "mixed" : "other";
};

// The labels of one `runs-on` all describe one runner: `[self-hosted, macOS]` is a Mac.
const labelRunner = (labels: ReadonlyArray<string>): Runner => {
  if (labels.some((label) => MAC_LABEL.test(label))) return "mac";
  // An expression (`${{ inputs.runner }}`) is unknown until the workflow runs.
  if (labels.length === 0 || labels.some((label) => label.includes("${{"))) return "unknown";
  return "other";
};

const runnerOf = (job: Job): Runner => {
  const axis = runsOnMatrixAxis(job);
  if (axis !== undefined) return matrixRunner(matrixAxisValues(job, axis));
  return labelRunner(stringsIn(valueOf(job.map, "runs-on")));
};

const runsOnlySomeOnMacs = (job: Job): boolean => runnerOf(job) === "mixed";

const buildsWithXcode = (job: Job, building: ReadonlySet<string>): boolean =>
  runnerOf(job) !== "other" && stepsOf(job).some((step) => isBuildStep(step, building));

const buildingOf = (context: Context) => context.options.buildingActions ?? NO_ACTIONS;

// ---- Positions in the text ----

const lineStartOf = (text: string, offset: number) => text.lastIndexOf("\n", offset - 1) + 1;
const columnOf = (text: string, offset: number) => offset - lineStartOf(text, offset);
const spaces = (count: number) => " ".repeat(count);

// Just past the line a node's value ends on, so new lines go below it (and its trailing comment).
const afterLastLine = (text: string, end: number) => {
  let last = end;
  while (last > 0 && /\s/.test(text[last - 1]!)) last--;
  const newline = text.indexOf("\n", last);
  return newline === -1 ? text.length : newline + 1;
};

const startOf = (node: Node) => node.range?.[0] ?? 0;
const endOf = (node: Node) => node.range?.[1] ?? 0;

const insertLines = (
  text: string,
  offset: number,
  lines: ReadonlyArray<string>,
  key?: string,
): Edit => {
  const atEndWithoutNewline = offset === text.length && text.length > 0 && !text.endsWith("\n");
  const body = atEndWithoutNewline ? `\n${lines.join("\n")}` : `${lines.join("\n")}\n`;
  return { start: offset, end: offset, text: body, ...(key === undefined ? {} : { key }) };
};

// The file's own indentation step, read from its first job: the job's keys sit one step in.
const indentOf = (text: string, root: YAMLMap): number => {
  const job = jobsOf(root)[0];
  const firstKey = nodeOf(job?.map.items[0]?.key);
  if (!job || !firstKey) return DEFAULT_INDENT;
  const step = columnOf(text, startOf(firstKey)) - columnOf(text, startOf(job.key));
  return step > 0 ? step : DEFAULT_INDENT;
};

// The column of a block sequence item's dash, and of the item's keys.
const itemColumns = (text: string, item: Node) => {
  const content = startOf(item);
  const lineStart = lineStartOf(text, content);
  const dash = text.lastIndexOf("-", content);
  const onSameLine = dash >= lineStart;
  return {
    dash: onSameLine ? dash - lineStart : columnOf(text, content) - 2,
    content: columnOf(text, content),
  };
};

// ---- The step ----

// One name per matrix combination, so each build of the job warms its own entries (the
// Action's `build` input).
const matrixBuildName = (job: Job): string | undefined => {
  const matrix = matrixOf(job);
  if (!matrix) return undefined;
  const axes = matrix.items
    .flatMap((pair) => stringsIn(pair.key))
    .filter((axis) => axis !== "include" && axis !== "exclude");
  const includes = valueOf(matrix, "include");
  const includedAxes = isSeq(includes)
    ? includes.items.flatMap((entry) =>
        isMap(entry) ? entry.items.flatMap((pair) => stringsIn(pair.key)) : [],
      )
    : [];
  const all = [...new Set([...axes, ...includedAxes])];
  if (all.length === 0) return undefined;
  return all.map((axis) => `\${{ matrix.${axis} }}`).join("-");
};

// The checkout's `path:`, when the repository is not checked out at the workspace root.
const checkoutPath = (job: Job): string | undefined => {
  const checkout = stepsOf(job).find((step) => /^actions\/checkout@/i.test(usesOf(step)));
  const inputs = checkout ? mapOf(valueOf(checkout, "with")) : undefined;
  return inputs ? stringOf(valueOf(inputs, "path")) : undefined;
};

const stepInputs = (job: Job): ReadonlyArray<readonly [string, string]> => {
  const build = matrixBuildName(job);
  const path = checkoutPath(job);
  return [
    ...(build === undefined ? [] : [["build", build] as const]),
    ...(path === undefined ? [] : [["workspace", `\${{ github.workspace }}/${path}`] as const]),
  ];
};

const stepLines = (job: Job, columns: { dash: number; content: number }, context: Context) => {
  const inputs = stepInputs(job);
  const key = spaces(columns.content);
  const inputLines = inputs.map(
    ([name, value]) => `${spaces(columns.content + context.indent)}${name}: ${value}`,
  );
  return [
    `${spaces(columns.dash)}- uses: ${context.options.actionRef}`,
    ...(runsOnlySomeOnMacs(job) ? [`${key}if: ${MAC_GUARD}`] : []),
    ...(inputs.length > 0 ? [`${key}with:`, ...inputLines] : []),
  ];
};

const stepNotes = (job: Job): ReadonlyArray<string> => [
  ...(runsOnlySomeOnMacs(job)
    ? [`The matrix also runs on other systems, so the step runs only where \`${MAC_GUARD}\`.`]
    : []),
  ...(matrixBuildName(job) === undefined
    ? []
    : ["Each matrix combination gets its own `build` name, so each warms its own entries."]),
  ...(checkoutPath(job) === undefined
    ? []
    : ["The checkout has a `path:`, so the step passes it as `workspace`."]),
];

// Where the step goes: after the last checkout or Xcode selection before the first build step,
// else right before the build step.
const stepEdit = (job: Job, context: Context): Edit => {
  const steps = stepsOf(job);
  const build = steps.findIndex((step) => isBuildStep(step, buildingOf(context)));
  const anchor = steps.slice(0, build).findLastIndex(isSetupStep);
  const columns = itemColumns(context.text, steps[build]!);
  const lines = stepLines(job, columns, context);
  if (anchor >= 0) {
    return insertLines(context.text, afterLastLine(context.text, endOf(steps[anchor]!)), lines);
  }
  const dashLine = lineStartOf(context.text, startOf(steps[build]!));
  return insertLines(context.text, dashLine, lines);
};

// ---- Permissions ----

type Grant = "granted" | "missing";

const grantsIdToken = (node: Node | undefined): Grant => {
  if (stringOf(node) === "write-all") return "granted";
  const map = mapOf(node);
  return map && stringOf(valueOf(map, "id-token")) === "write" ? "granted" : "missing";
};

// `id-token: write` in a block map of permissions: its value set, or the line added.
const grantInMap = (text: string, map: YAMLMap, key?: string): Edit => {
  const existing = valueOf(map, "id-token");
  const keyed = key === undefined ? {} : { key };
  if (existing) return { start: startOf(existing), end: endOf(existing), text: "write", ...keyed };
  const column = columnOf(text, startOf(nodeOf(map.items[0]?.key) ?? map));
  return insertLines(
    text,
    afterLastLine(text, endOf(map)),
    [`${spaces(column)}id-token: write`],
    key,
  );
};

const isBlockMap = (node: Node | undefined): node is YAMLMap =>
  isMap(node) && !node.flow && node.items.length > 0;

// A `permissions:` block for a job that has none, below the pair it follows (`runs-on` or `uses`).
const jobPermissionsEdit = (job: Job, after: Anchor, context: Context): Edit => {
  const column = columnOf(context.text, startOf(after.key));
  const offset = afterLastLine(context.text, endOf(after.value ?? after.key));
  const inner = spaces(column + context.indent);
  const lines = [
    `${spaces(column)}permissions:`,
    `${inner}contents: read`,
    `${inner}id-token: write`,
  ];
  return insertLines(context.text, offset, lines, `permissions:${job.id}`);
};

const NARROWED =
  "It now gets `contents: read` and `id-token: write` only; add any other permission its steps need.";

const workflowGrantNote = (workflow: Node | undefined, context: Context) => {
  if (workflow === undefined && isReusable(context.root)) {
    return `The job used the permissions its caller passed. ${NARROWED}`;
  }
  if (workflow === undefined) {
    return `The job used the repository's default token permissions. ${NARROWED}`;
  }
  return `The workflow's \`permissions\` do not include \`id-token: write\`. ${NARROWED}`;
};

interface PermissionsOutcome {
  readonly edits: ReadonlyArray<Edit>;
  readonly notes: ReadonlyArray<string>;
  readonly manual: boolean;
}

const NO_CHANGE: PermissionsOutcome = { edits: [], notes: [], manual: false };

const jobLevelPermissions = (job: Job, permissions: Node, context: Context): PermissionsOutcome => {
  if (grantsIdToken(permissions) === "granted") return NO_CHANGE;
  if (isBlockMap(permissions)) {
    return {
      edits: [grantInMap(context.text, permissions)],
      notes: ["`id-token: write` goes into the job's permissions."],
      manual: false,
    };
  }
  const note =
    "Its `permissions` are written in a form the plan does not edit: add `id-token: write` to them.";
  return { edits: [], notes: [note], manual: true };
};

// `id-token: write` where this job gets its token permissions from: its own `permissions`, the
// workflow's, or (when the workflow's cannot take one more line) a new block on the job.
const permissionsFor = (
  job: Job,
  after: Anchor | undefined,
  context: Context,
): PermissionsOutcome => {
  const own = valueOf(job.map, "permissions");
  if (own !== undefined) return jobLevelPermissions(job, own, context);
  const workflow = valueOf(context.root, "permissions");
  if (grantsIdToken(workflow) === "granted") return NO_CHANGE;
  if (isBlockMap(workflow)) {
    const edit = grantInMap(context.text, workflow, "permissions:workflow");
    return {
      edits: [edit],
      notes: ["`id-token: write` goes into the workflow's permissions."],
      manual: false,
    };
  }
  if (!after) {
    return { edits: [], notes: ["Add `id-token: write` to the job's permissions."], manual: true };
  }
  return {
    edits: [jobPermissionsEdit(job, after, context)],
    notes: [workflowGrantNote(workflow, context)],
    manual: false,
  };
};

// ---- Triggers ----

const DISPATCH_ADDED =
  "`workflow_dispatch` goes into `on:`, so the dashboard's Fill the cache now can start the " +
  "workflow on the default branch.";
const DISPATCH_MANUAL =
  "Add `workflow_dispatch` to `on:` by hand, so the dashboard's Fill the cache now can start " +
  "the workflow.";
const NO_WRITING_EVENT =
  "The workflow does not run on pushes, so none of its runs writes the cache by itself: Fill " +
  "the cache now on the dashboard starts it on the default branch, and that run fills it.";

// Jobs whose workflow gets the trigger: the ones that run the Action after the change.
const DISPATCHED: ReadonlySet<JobStatus> = new Set(["add", "set-up", "calls"]);

interface TriggerOutcome {
  readonly edits: ReadonlyArray<Edit>;
  readonly notes: ReadonlyArray<string>;
}

// `workflow_dispatch` appended to `on:` in whichever form the file writes it.
const dispatchEdit = (text: string, on: Node): Edit | undefined => {
  if (isScalar(on)) {
    return { start: startOf(on), end: endOf(on), text: `[${stringOf(on)}, ${DISPATCH}]` };
  }
  if (isSeq(on) && on.flow) {
    const bracket = text.lastIndexOf("]", endOf(on));
    const separator = on.items.length > 0 ? ", " : "";
    return { start: bracket, end: bracket, text: `${separator}${DISPATCH}` };
  }
  if (isSeq(on) && on.items.length > 0) {
    const columns = itemColumns(text, nodeOf(on.items[0]) ?? on);
    return insertLines(text, afterLastLine(text, endOf(on)), [
      `${spaces(columns.dash)}- ${DISPATCH}`,
    ]);
  }
  if (isBlockMap(on)) {
    const column = columnOf(text, startOf(nodeOf(on.items[0]?.key) ?? on));
    return insertLines(text, afterLastLine(text, endOf(on)), [`${spaces(column)}${DISPATCH}:`]);
  }
  return undefined;
};

const writingNotes = (triggers: ReadonlyArray<string>) =>
  triggers.some((trigger) => WRITING_EVENTS.has(trigger)) ? [] : [NO_WRITING_EVENT];

const triggerOutcome = (context: Context, jobs: ReadonlyArray<JobPlan>): TriggerOutcome => {
  const triggers = triggersOf(context.root);
  const dispatched = jobs.some((job) => DISPATCHED.has(job.status));
  if (!dispatched || isReusable(context.root)) return { edits: [], notes: [] };
  if (triggers.includes(DISPATCH)) return { edits: [], notes: writingNotes(triggers) };
  const on = valueOf(context.root, "on");
  const edit = on === undefined ? undefined : dispatchEdit(context.text, on);
  if (!edit) return { edits: [], notes: [DISPATCH_MANUAL, ...writingNotes(triggers)] };
  return { edits: [edit], notes: [DISPATCH_ADDED, ...writingNotes(triggers)] };
};

// ---- Jobs ----

const outcome = (
  job: Job,
  status: JobStatus,
  notes: ReadonlyArray<string>,
  edits: ReadonlyArray<Edit> = [],
): JobOutcome => ({
  plan: { job: job.id, status, notes },
  edits,
});

const runsOnAnchor = (job: Job) => anchorOf(job.map, "runs-on");

const planSetUpJob = (job: Job, context: Context): JobOutcome => {
  const steps = stepsOf(job);
  const firstBuild = steps.findIndex((step) => isBuildStep(step, buildingOf(context)));
  const late = steps.findIndex(isWarmbuildStep) > firstBuild;
  const permissions = permissionsFor(job, runsOnAnchor(job), context);
  const lateNote = late
    ? ["The Warmbuild step comes after the first build step; move it before."]
    : [];
  return outcome(job, "set-up", [...lateNote, ...permissions.notes], permissions.edits);
};

const hasBlockSteps = (job: Job) => {
  const steps = valueOf(job.map, "steps");
  return isSeq(steps) && !steps.flow;
};

const planBuildJob = (job: Job, context: Context): JobOutcome => {
  if (stepsOf(job).some(isWarmbuildStep)) return planSetUpJob(job, context);
  if (!hasBlockSteps(job)) {
    return outcome(job, "manual", ["Its steps are written in flow style; add the step by hand."]);
  }
  const permissions = permissionsFor(job, runsOnAnchor(job), context);
  const runner =
    runnerOf(job) === "unknown"
      ? ["`runs-on` is an expression; the plan takes it for a Mac because the job runs xcodebuild."]
      : [];
  const notes = [...stepNotes(job), ...runner, ...permissions.notes];
  return outcome(job, permissions.manual ? "manual" : "add", notes, [
    stepEdit(job, context),
    ...permissions.edits,
  ]);
};

const planCallerJob = (job: Job, uses: string, context: Context): JobOutcome | undefined => {
  if (REMOTE_WORKFLOW.test(uses)) {
    return outcome(job, "remote-call", [
      `It calls \`${uses}\`: if that workflow builds with Xcode, add the Action there.`,
    ]);
  }
  const local = LOCAL_WORKFLOW.exec(uses)?.[1];
  if (local === undefined || !context.xcodeCallees.has(local)) return undefined;
  const permissions = permissionsFor(job, anchorOf(job.map, "uses"), context);
  const notes = [
    `\`${local}\` builds with Xcode; a called workflow gets only the permissions its caller grants.`,
  ];
  return outcome(
    job,
    permissions.manual ? "manual" : "calls",
    [...notes, ...permissions.notes],
    permissions.edits,
  );
};

const planJob = (job: Job, context: Context): JobOutcome | undefined => {
  const uses = stringOf(valueOf(job.map, "uses"));
  if (uses !== undefined) return planCallerJob(job, uses, context);
  return buildsWithXcode(job, buildingOf(context)) ? planBuildJob(job, context) : undefined;
};

// ---- Files ----

const applyEdits = (text: string, edits: ReadonlyArray<Edit>): string => {
  const unique = edits.filter(
    (edit, index) =>
      edit.key === undefined || edits.findIndex((other) => other.key === edit.key) === index,
  );
  // From the end, so earlier offsets stay valid; at one offset, in the order the jobs come.
  const ordered = unique
    .map((edit, index) => ({ edit, index }))
    .toSorted((a, b) => b.edit.start - a.edit.start || b.index - a.index);
  return ordered.reduce(
    (result, { edit }) => result.slice(0, edit.start) + edit.text + result.slice(edit.end),
    text,
  );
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

const parse = (file: WorkflowFile): Parsed => {
  const document = parseDocument(file.text);
  // YAML's messages quote the offending lines below the first; the first says what and where.
  const error = document.errors[0]?.message.split("\n")[0];
  if (error !== undefined) return { file, root: undefined, error };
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

/** The plan for one workflow file, alone (a reusable workflow's callers are in other files). */
export const planWorkflow = (file: WorkflowFile, options: PlanOptions): WorkflowPlan =>
  planWorkflows([file], options)[0]!;

/** The plan for a repository's workflow files, in their order. */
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

/** Whether a plan changes its file. */
export const changes = (plan: WorkflowPlan) => plan.patch !== "";

export const NEW_WORKFLOW_PATH = ".github/workflows/build.yml";

/** A workflow for a repository that has none yet: the setup page's, on its default branch. */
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
