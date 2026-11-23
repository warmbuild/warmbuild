// What kind of work a GitHub Actions step is, from its name and, when the workflow file is known,
// the command it runs. GitHub's jobs API gives only names: an unnamed step is "Run <first line>",
// a named one is whatever the author wrote ("macOS 26, Xcode 26.2"), so the workflow's `run:` or
// `uses:` decides wherever it can be found, and the name decides the rest.
import { parse } from "yaml";

export const STEP_CATEGORIES = [
  "setup",
  "checkout",
  "xcode",
  "dependencies",
  "build",
  "test",
  "lint",
  "upload",
  "other",
] as const;

export type StepCategory = (typeof STEP_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<StepCategory, string> = {
  setup: "Runner setup",
  checkout: "Checkout",
  xcode: "Xcode select",
  dependencies: "Dependencies",
  build: "Build",
  test: "Test",
  lint: "Lint",
  upload: "Upload",
  other: "Other",
};

/** A step as the workflow file writes it. */
export interface WorkflowStep {
  readonly name?: string;
  readonly run?: string;
  readonly uses?: string;
}

// GitHub's own steps around every job.
const RUNNER_STEP = /^(set up job|complete job|post job cleanup\.?|set up runner)$/i;
// "Post Run actions/checkout@v4", "Post Cache": the cleanup half of an earlier step.
const POST_STEP = /^post (run )?/i;
const RUN_PREFIX = /^run /i;
// What GitHub puts before a post step's name, which may itself be "Run …".
const POST_PREFIX = /^post /i;

/** One case-insensitive pattern from alternatives, one per line where a list is long. */
const anyOf = (alternatives: ReadonlyArray<string>) => new RegExp(alternatives.join("|"), "i");

// Commands that compile or run tests; which of the two follows from the words around them.
const BUILD_TOOL =
  /\b(xcodebuild|swift (build|test)|fastlane|tuist (build|test)|xctool|bazel|gym|scan)\b/i;
// `xcodebuild -resolvePackageDependencies` resolves packages; it compiles nothing.
const RESOLVE_COMMAND = /resolvePackageDependencies|swift package resolve|tuist (install|fetch)/i;
// Xcode itself: picking a version, first-launch setup, platform downloads, version checks.
const XCODE_COMMAND = anyOf([
  "xcode-select",
  "setup-xcode",
  "\\bxcodes\\b",
  "xcversion",
  "runFirstLaunch",
  "downloadPlatform",
  "xcodebuild -(version|showsdks)\\s*$",
]);
// "build-for-testing" only builds; "test-without-building" only tests.
const BUILD_FOR_TESTING = /build[-_ ]for[-_ ]testing/gi;
const TEST_WORD = /\btest|\bxctest|\bscan\b|\bspecs?\b|snapshot/i;

const CHECKOUT_COMMAND = /actions\/checkout|\bgit (clone|submodule)/i;
const LINT_TOOL = /swiftlint|swiftformat|swift-format|\bdanger\b|periphery/i;
const DEPENDENCY_COMMAND = anyOf([
  "pod install",
  "carthage (bootstrap|update|checkout)",
  "brew (install|bundle)",
  "bundle install",
  "mint (bootstrap|install)",
  "actions/cache",
  "setup-ruby",
  "setup-node",
  "mise-action",
  "npm (ci|install)",
  "yarn install",
]);

const UPLOAD_ACTION = /upload-artifact|upload-sarif|codecov|coveralls|^upload\b|^publish\b/i;
const CHECKOUT = /actions\/checkout|^checkout\b|\bgit (clone|submodule)|submodule/i;
const XCODE_NAME =
  /(select|switch|set ?up|set|install|use) xcode(?![a-z])|xcode[ -]select|setup-xcode|xcodes/i;
const LINT = /lint|swiftformat|swift-format|\bformat\b|danger|periphery|\bcheck format/i;
const TESTS = /\btests?\b|\btesting\b|\bxctest|\bspecs?\b|snapshot|test plan/i;
const BUILD_FOR = /\bbuild\b.*\bfor testing\b|build[-_ ]for[-_ ]testing/i;
const BUILDS = /\bbuild|compil|archive|\banaly[sz]e|^(debug|release)$|\bgym\b/i;
const DEPENDENCY_WORDS = [
  "pods?",
  "cocoapods",
  "carthage",
  "resolve",
  "dependenc",
  "packages?",
  "spm",
  "bundle install",
  "brew",
  "homebrew",
  "mint",
  "gems?",
  "npm",
  "yarn",
  "pnpm",
  "install",
  "cache",
  "restore",
  "download",
  "setup[- ]ruby",
  "setup[- ]node",
  "mise",
  "asdf",
];
const DEPENDENCIES = anyOf([`\\b(${DEPENDENCY_WORDS.join("|")})\\b`]);
const LATE_UPLOAD = /upload|testflight|notari[sz]|deploy|app store/i;

/** A compile or test command: tests when it runs them, build otherwise. */
const buildOrTest = (command: string): StepCategory => {
  const withoutBuildForTesting = command.replace(BUILD_FOR_TESTING, "");
  return TEST_WORD.test(withoutBuildForTesting) ? "test" : "build";
};

/** The category a step's text says, by the first rule that matches. */
const byWords = (text: string): StepCategory => {
  if (UPLOAD_ACTION.test(text)) return "upload";
  if (BUILD_TOOL.test(text)) return buildOrTest(text);
  if (CHECKOUT.test(text)) return "checkout";
  if (XCODE_NAME.test(text)) return "xcode";
  if (LINT.test(text)) return "lint";
  if (BUILD_FOR.test(text)) return "build";
  if (TESTS.test(text)) return "test";
  if (BUILDS.test(text)) return "build";
  if (DEPENDENCIES.test(text)) return "dependencies";
  if (LATE_UPLOAD.test(text)) return "upload";
  return "other";
};

/**
 * A `run:` script or a `uses:` reference, by the tools it calls only: a script's other words
 * (`hdiutil -format UDZO`, `echo "Uploading…"`) say little, so anything else falls to the name.
 */
const byCommand = (command: string): StepCategory => {
  if (RESOLVE_COMMAND.test(command)) return "dependencies";
  if (BUILD_TOOL.test(command)) return buildOrTest(command);
  if (XCODE_COMMAND.test(command)) return "xcode";
  if (UPLOAD_ACTION.test(command)) return "upload";
  if (CHECKOUT_COMMAND.test(command)) return "checkout";
  if (LINT_TOOL.test(command)) return "lint";
  if (DEPENDENCY_COMMAND.test(command)) return "dependencies";
  return "other";
};

/** The step's category: its command when known and telling, else its name. */
export const stepCategory = (name: string, command?: string): StepCategory => {
  const trimmed = name.trim();
  if (RUNNER_STEP.test(trimmed)) return "setup";
  if (POST_STEP.test(trimmed)) return stepCategory(trimmed.replace(POST_STEP, ""), command);
  const fromCommand = command === undefined ? "other" : byCommand(command);
  if (fromCommand !== "other") return fromCommand;
  // An unnamed step's name is its command's first line; a named one may also start with "Run".
  const words = trimmed.replace(RUN_PREFIX, "");
  const fromName = byCommand(words);
  return fromName === "other" ? byWords(words) : fromName;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringField = (record: Record<string, unknown>, key: string) => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

const toStep = (raw: unknown): WorkflowStep | undefined => {
  if (!isRecord(raw)) return undefined;
  const name = stringField(raw, "name");
  const run = stringField(raw, "run");
  const uses = stringField(raw, "uses");
  return {
    ...(name === undefined ? {} : { name }),
    ...(run === undefined ? {} : { run }),
    ...(uses === undefined ? {} : { uses }),
  };
};

const jobSteps = (job: unknown): ReadonlyArray<WorkflowStep> => {
  if (!isRecord(job) || !Array.isArray(job["steps"])) return [];
  return job["steps"].flatMap((raw) => toStep(raw) ?? []);
};

/** Every step of every job in a workflow file; nothing when the file does not parse. */
export const workflowSteps = (text: string): ReadonlyArray<WorkflowStep> => {
  try {
    const document: unknown = parse(text);
    if (!isRecord(document) || !isRecord(document["jobs"])) return [];
    return Object.values(document["jobs"]).flatMap(jobSteps);
  } catch {
    return [];
  }
};

const EXPRESSION = /\$\{\{[^}]*\}\}/g;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A name with `${{ matrix.xcode }}` in it matches what GitHub shows after evaluating it. */
const namePattern = (name: string) => {
  const parts = name.trim().split(EXPRESSION).map(escapeRegExp);
  return new RegExp(`^${parts.join(".*?")}$`, "i");
};

const firstLine = (text: string) => text.trim().split("\n")[0]?.trim() ?? "";

/** GitHub shows an unnamed step as "Run " and its command's first line (or the action). */
const unnamedMatches = (step: WorkflowStep, shown: string) => {
  if (!RUN_PREFIX.test(shown)) return false;
  const rest = shown.replace(RUN_PREFIX, "").trim();
  const source = step.run === undefined ? (step.uses ?? "") : firstLine(step.run);
  return source !== "" && (source.startsWith(rest) || rest.startsWith(source));
};

/** A name that is only an expression (`${{ matrix.name }}`) matches anything: the last resort. */
const onlyExpression = (name: string) => name.replace(EXPRESSION, "").trim() === "";

const exactName = (step: WorkflowStep, shown: string) =>
  step.name !== undefined && step.name.trim().toLowerCase() === shown.toLowerCase();

const templateName = (step: WorkflowStep, shown: string) =>
  step.name !== undefined && !onlyExpression(step.name) && namePattern(step.name).test(shown);

const unnamed = (step: WorkflowStep, shown: string) =>
  step.name === undefined && unnamedMatches(step, shown);

const anyExpression = (step: WorkflowStep) => step.name !== undefined && onlyExpression(step.name);

/** The command behind a step GitHub names `shown`, if the workflow has it: the closest match. */
export const commandFor = (steps: ReadonlyArray<WorkflowStep>, shown: string) => {
  const bare = shown.trim().replace(POST_PREFIX, "");
  const step =
    steps.find((candidate) => exactName(candidate, bare)) ??
    steps.find((candidate) => templateName(candidate, bare)) ??
    steps.find((candidate) => unnamed(candidate, bare)) ??
    steps.find(anyExpression);
  return step?.run ?? step?.uses;
};
