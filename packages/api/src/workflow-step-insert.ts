import { isMap, isSeq } from "yaml";
import { buildingOf, type Context } from "./workflow-context.ts";
import { isBuildStep, isSetupStep, runsOnlySomeOnMacs, usesOf } from "./workflow-steps.ts";
import {
  afterLastLine,
  endOf,
  insertLines,
  itemColumns,
  lineStartOf,
  spaces,
  startOf,
  type Edit,
} from "./workflow-text-edits.ts";
import {
  mapOf,
  matrixOf,
  stepsOf,
  stringOf,
  stringsIn,
  valueOf,
  type Job,
} from "./workflow-yaml.ts";

export const MAC_GUARD = "runner.os == 'macOS'";

const isMatrixAxis = (axis: string) => axis !== "include" && axis !== "exclude";

const includedAxes = (includes: unknown): ReadonlyArray<string> =>
  isSeq(includes)
    ? includes.items.flatMap((entry) =>
        isMap(entry) ? entry.items.flatMap((pair) => stringsIn(pair.key)) : [],
      )
    : [];

const matrixBuildName = (job: Job): string | undefined => {
  const matrix = matrixOf(job);
  if (!matrix) return undefined;
  const axes = matrix.items.flatMap((pair) => stringsIn(pair.key)).filter(isMatrixAxis);
  const all = [...new Set([...axes, ...includedAxes(valueOf(matrix, "include"))])];
  if (all.length === 0) return undefined;
  return all.map((axis) => `\${{ matrix.${axis} }}`).join("-");
};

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

export const stepNotes = (job: Job): ReadonlyArray<string> => [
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

// The Action reads which Xcode is selected, so it goes after the last checkout or Xcode selection
// before the first build step; without one, right before the build step.
export const stepEdit = (job: Job, context: Context): Edit => {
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
