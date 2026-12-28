import { Array as Arr } from "effect";
import { matchesAny, projectInput, projectRoots, underRoot } from "./project/roots.ts";
import { manifestChanges, reasonsWhy, runAllReason } from "./selection-reasons.ts";
import type { SwiftFacts } from "./swift-source.ts";
import { targetOf } from "./test-targets.ts";

export interface Tree {
  readonly paths: ReadonlyArray<string>;
  readonly swift: ReadonlyMap<string, SwiftFacts>;
  readonly manifests?: ReadonlyMap<string, string>;
}

export interface Options {
  readonly depth: number;
  readonly maxFiles: number;
  readonly ignore: ReadonlyArray<RegExp>;
  readonly targets: ReadonlyMap<string, string>;
  readonly sample: number;
  readonly seed: string;
  readonly always: ReadonlyArray<string>;
  readonly testWorkflows: ReadonlySet<string>;
}

export const defaultOptions: Options = {
  depth: 2,
  maxFiles: 40,
  ignore: [],
  targets: new Map(),
  sample: 0,
  seed: "",
  always: [],
  testWorkflows: new Set(),
};

export interface TestFile {
  readonly path: string;
  readonly target: string;
  readonly suites: ReadonlyArray<string>;
  readonly tests: number;
  readonly ui: boolean;
}

export interface Selection {
  readonly all: boolean;
  readonly reason: string;
  readonly changed: number;
  readonly files: ReadonlyArray<TestFile>;
  readonly targets: ReadonlyArray<string>;
  readonly ids: ReadonlyArray<string>;
  readonly selectedTests: number;
  readonly totalTests: number;
  readonly why: ReadonlyMap<string, string>;
}

export interface SelectionContext {
  readonly changed: ReadonlyArray<string>;
  readonly testFiles: ReadonlyArray<TestFile>;
  readonly targets: ReadonlyArray<string>;
}

const NEVER_BUILD_INPUTS: ReadonlyArray<RegExp> = [
  /\.md$/i,
  /(^|\/)(LICENSE|CODEOWNERS)$/,
  /(^|\/)\.gitignore$/,
  /(^|\/)\.swiftlint\.yml$/,
  /(^|\/)\.swiftformat$/,
];

const testFilesOf = (head: Tree, options: Options): Array<TestFile> =>
  [...head.swift]
    .filter(([, facts]) => facts.tests > 0)
    .map(([path, facts]) => ({
      path,
      target: targetOf(path, options.targets),
      suites: facts.suites,
      tests: facts.tests,
      ui: facts.ui,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

const targetsOf = (files: ReadonlyArray<TestFile>) =>
  Arr.dedupe(files.map((file) => file.target)).sort();

const testCount = (files: ReadonlyArray<TestFile>) =>
  files.reduce((sum, file) => sum + file.tests, 0);

const suiteIds = (files: ReadonlyArray<TestFile>) =>
  Arr.dedupe(files.flatMap((file) => file.suites.map((suite) => `${file.target}/${suite}`))).sort();

const everything = (context: SelectionContext, reason: string): Selection => ({
  all: true,
  reason,
  changed: context.changed.length,
  files: context.testFiles,
  targets: context.targets,
  ids: [],
  selectedTests: testCount(context.testFiles),
  totalTests: testCount(context.testFiles),
  why: new Map(),
});

const some = (
  context: SelectionContext,
  reason: string,
  why: ReadonlyMap<string, string>,
): Selection => {
  const files = context.testFiles.filter((file) => why.has(file.path));
  return {
    all: false,
    reason,
    changed: context.changed.length,
    files,
    targets: context.targets,
    ids: suiteIds(files),
    selectedTests: testCount(files),
    totalTests: testCount(context.testFiles),
    why,
  };
};

const selectionReason = (
  projectTests: ReadonlyMap<string, string>,
  inputs: ReadonlyArray<string>,
  changedSwift: number,
) => {
  if (projectTests.size > 0) {
    return `project targets changed: ${[...projectTests.keys()].join(", ")}`;
  }
  if (inputs.length === 0) return "no project or test file changed";
  return `${changedSwift} Swift file${changedSwift === 1 ? "" : "s"} changed`;
};

const isRelevant = (options: Options) => (path: string) =>
  !matchesAny(NEVER_BUILD_INPUTS, path) && !matchesAny(options.ignore, path);

export const select = (
  base: Tree,
  head: Tree,
  changed: ReadonlyArray<string>,
  options: Options = defaultOptions,
): Selection => {
  const testFiles = testFilesOf(head, options);
  const context: SelectionContext = { changed, testFiles, targets: targetsOf(testFiles) };
  const relevant = changed.filter(isRelevant(options));
  const manifests = manifestChanges(base, head, relevant, options);
  if (manifests.runAll !== undefined) return everything(context, manifests.runAll);
  const roots = projectRoots([...base.paths, ...head.paths]);
  const builds = projectInput(base, head, roots, options.targets);
  const inputs = relevant.filter(
    (path) => underRoot(roots, path) && !manifests.narrowed.has(path) && builds(path),
  );
  const { projectTests } = manifests;
  const runAll = runAllReason(context, projectTests, inputs, options);
  if (runAll) return everything(context, runAll);
  const { why, changedSwift } = reasonsWhy(base, head, context, inputs, projectTests, options);
  return some(context, selectionReason(projectTests, inputs, changedSwift.size), why);
};

export const runAll = (
  head: Tree,
  reason: string,
  options: Options = defaultOptions,
): Selection => {
  const testFiles = testFilesOf(head, options);
  return everything({ changed: [], testFiles, targets: targetsOf(testFiles) }, reason);
};
