import type { Node, YAMLMap } from "yaml";
import type { Context } from "./workflow-context.ts";
import {
  afterLastLine,
  columnOf,
  endOf,
  insertLines,
  spaces,
  startOf,
  type Edit,
} from "./workflow-text-edits.ts";
import {
  isBlockMap,
  isReusable,
  mapOf,
  nodeOf,
  stringOf,
  valueOf,
  type Anchor,
  type Job,
} from "./workflow-yaml.ts";

type Grant = "granted" | "missing";

export interface PermissionsOutcome {
  readonly edits: ReadonlyArray<Edit>;
  readonly notes: ReadonlyArray<string>;
  readonly manual: boolean;
}

const NO_CHANGE: PermissionsOutcome = { edits: [], notes: [], manual: false };

const NARROWED =
  "It now gets `contents: read` and `id-token: write` only; add any other permission its steps need.";

const grantsIdToken = (node: Node | undefined): Grant => {
  if (stringOf(node) === "write-all") return "granted";
  const map = mapOf(node);
  return map && stringOf(valueOf(map, "id-token")) === "write" ? "granted" : "missing";
};

const grantInMap = (text: string, map: YAMLMap, sameEditKey?: string): Edit => {
  const existing = valueOf(map, "id-token");
  const keyed = sameEditKey === undefined ? {} : { sameEditKey };
  if (existing) return { start: startOf(existing), end: endOf(existing), text: "write", ...keyed };
  const column = columnOf(text, startOf(nodeOf(map.items[0]?.key) ?? map));
  return insertLines(
    text,
    afterLastLine(text, endOf(map)),
    [`${spaces(column)}id-token: write`],
    sameEditKey,
  );
};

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

const workflowGrantNote = (workflow: Node | undefined, context: Context) => {
  if (workflow === undefined && isReusable(context.root)) {
    return `The job used the permissions its caller passed. ${NARROWED}`;
  }
  if (workflow === undefined) {
    return `The job used the repository's default token permissions. ${NARROWED}`;
  }
  return `The workflow's \`permissions\` do not include \`id-token: write\`. ${NARROWED}`;
};

const jobLevelPermissions = (permissions: Node, context: Context): PermissionsOutcome => {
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

export const permissionsFor = (
  job: Job,
  after: Anchor | undefined,
  context: Context,
): PermissionsOutcome => {
  const own = valueOf(job.map, "permissions");
  if (own !== undefined) return jobLevelPermissions(own, context);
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
