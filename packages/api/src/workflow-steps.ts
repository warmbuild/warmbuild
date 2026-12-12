import { isMap, isSeq, type YAMLMap } from "yaml";
import { matrixOf, stepsOf, stringOf, stringsIn, valueOf, type Job } from "./workflow-yaml.ts";

// `swift build` is left out: the Action configures xcodebuild only.
const BUILD_COMMAND = /\bxcodebuild\b|\bfastlane\s+[a-z]|\btuist\s+(build|test|xcodebuild)\b/i;
const BUILD_ACTION =
  /^(maierj\/fastlane-action|mxcl\/xcodebuild|sersoft-gmbh\/xcodebuild-action|yukiarrr\/ios-build-action)@/i;
const SETUP_ACTION = /^(actions\/checkout|maxim-lobanov\/setup-xcode)@/i;
const SETUP_COMMAND = /\bxcode-select\s+(-s|--switch)\b|\bDEVELOPER_DIR=/;
const WARMBUILD_ACTION = /^warmbuild\/action@/i;
// Teams name their own or larger Macs after Xcode (`xcode-27`, `self-xcode160`).
const MAC_LABEL = /macos|xcode/i;
const LOCAL_ACTION = /^\.\/[^@\s]+$/;
const RUNS_ON_MATRIX = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/;

export const NO_ACTIONS: ReadonlySet<string> = new Set();

export const usesOf = (step: YAMLMap) => stringOf(valueOf(step, "uses")) ?? "";
const runOf = (step: YAMLMap) => stringOf(valueOf(step, "run")) ?? "";

export const localActionOf = (step: YAMLMap) => {
  const uses = usesOf(step).replace(/\/$/, "");
  return LOCAL_ACTION.test(uses) ? uses : undefined;
};

export const isBuildStep = (step: YAMLMap, building: ReadonlySet<string>) =>
  BUILD_COMMAND.test(runOf(step)) ||
  BUILD_ACTION.test(usesOf(step)) ||
  building.has(localActionOf(step) ?? "");

export const isSetupStep = (step: YAMLMap) =>
  SETUP_ACTION.test(usesOf(step)) || SETUP_COMMAND.test(runOf(step));

export const isWarmbuildStep = (step: YAMLMap) => WARMBUILD_ACTION.test(usesOf(step));

export type Runner = "mac" | "mixed" | "other" | "unknown";

const matrixAxisValues = (job: Job, axis: string): ReadonlyArray<string> => {
  const matrix = matrixOf(job);
  if (!matrix) return [];
  const includes = valueOf(matrix, "include");
  const included = isSeq(includes)
    ? includes.items.flatMap((entry) => (isMap(entry) ? stringsIn(valueOf(entry, axis)) : []))
    : [];
  return [...stringsIn(valueOf(matrix, axis)), ...included];
};

const runsOnMatrixAxis = (job: Job) =>
  RUNS_ON_MATRIX.exec(stringOf(valueOf(job.map, "runs-on"))?.trim() ?? "")?.[1];

const matrixRunner = (values: ReadonlyArray<string>): Runner => {
  if (values.length === 0) return "unknown";
  const macs = values.filter((value) => MAC_LABEL.test(value)).length;
  if (macs === values.length) return "mac";
  return macs > 0 ? "mixed" : "other";
};

const isExpression = (label: string) => label.includes("${{");

const labelRunner = (labels: ReadonlyArray<string>): Runner => {
  if (labels.some((label) => MAC_LABEL.test(label))) return "mac";
  if (labels.length === 0 || labels.some(isExpression)) return "unknown";
  return "other";
};

export const runnerOf = (job: Job): Runner => {
  const axis = runsOnMatrixAxis(job);
  if (axis !== undefined) return matrixRunner(matrixAxisValues(job, axis));
  return labelRunner(stringsIn(valueOf(job.map, "runs-on")));
};

export const runsOnlySomeOnMacs = (job: Job): boolean => runnerOf(job) === "mixed";

export const buildsWithXcode = (job: Job, building: ReadonlySet<string>): boolean =>
  runnerOf(job) !== "other" && stepsOf(job).some((step) => isBuildStep(step, building));
