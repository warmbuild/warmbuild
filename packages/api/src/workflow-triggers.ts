import { isScalar, isSeq, type Node } from "yaml";
import type { Context } from "./workflow-context.ts";
import type { JobPlan, JobStatus } from "./workflow-setup.ts";
import {
  afterLastLine,
  columnOf,
  endOf,
  insertLines,
  itemColumns,
  spaces,
  startOf,
  type Edit,
} from "./workflow-text-edits.ts";
import { isBlockMap, isReusable, nodeOf, stringOf, triggersOf, valueOf } from "./workflow-yaml.ts";

const DISPATCH = "workflow_dispatch";
// The cache API's WRITE_EVENTS less workflow_dispatch: a run started by hand is no steady writer.
const WRITING_EVENTS: ReadonlySet<string> = new Set(["push", "schedule", "merge_group"]);
const JOBS_RUNNING_THE_ACTION: ReadonlySet<JobStatus> = new Set(["add", "set-up", "calls"]);

const DISPATCH_ADDED =
  "`workflow_dispatch` goes into `on:`, so the dashboard's Fill the cache now can start the " +
  "workflow on the default branch.";
const DISPATCH_MANUAL =
  "Add `workflow_dispatch` to `on:` by hand, so the dashboard's Fill the cache now can start " +
  "the workflow.";
const NO_WRITING_EVENT =
  "The workflow does not run on pushes, so none of its runs writes the cache by itself: Fill " +
  "the cache now on the dashboard starts it on the default branch, and that run fills it.";

export interface TriggerOutcome {
  readonly edits: ReadonlyArray<Edit>;
  readonly notes: ReadonlyArray<string>;
}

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

export const triggerOutcome = (context: Context, jobs: ReadonlyArray<JobPlan>): TriggerOutcome => {
  const triggers = triggersOf(context.root);
  const runsTheAction = jobs.some((job) => JOBS_RUNNING_THE_ACTION.has(job.status));
  if (!runsTheAction || isReusable(context.root)) return { edits: [], notes: [] };
  if (triggers.includes(DISPATCH)) return { edits: [], notes: writingNotes(triggers) };
  const on = valueOf(context.root, "on");
  const edit = on === undefined ? undefined : dispatchEdit(context.text, on);
  if (!edit) return { edits: [], notes: [DISPATCH_MANUAL, ...writingNotes(triggers)] };
  return { edits: [edit], notes: [DISPATCH_ADDED, ...writingNotes(triggers)] };
};
