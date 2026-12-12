import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { Array as Arr } from "effect";
import type { SwiftFacts } from "./swift-source.ts";
import { namedByProjects } from "./project-files.ts";
import { projectChange } from "./xcode-gen.ts";

// One version of the repository as selection sees it: every tracked path, and the facts of each
// Swift file below a project or package root.
export interface Tree {
  readonly paths: ReadonlyArray<string>;
  readonly swift: ReadonlyMap<string, SwiftFacts>;
  // The text of each XcodeGen project.yml, so a change confined to target blocks can be narrowed,
  // and of each .xcodeproj's project.pbxproj, which names the files a project builds from.
  readonly manifests?: ReadonlyMap<string, string>;
}

export interface Options {
  // Edges a test file may follow to reach a changed file.
  readonly depth: number;
  // More changed files than this run everything.
  readonly maxFiles: number;
  // Changed paths that never affect a test (documentation, tooling), as regular expressions.
  readonly ignore: ReadonlyArray<RegExp>;
  // Test directory → target name, where the directory name is not the target's.
  readonly targets: ReadonlyMap<string, string>;
  // Share of the unselected test files to run anyway, seeded by `seed`.
  readonly sample: number;
  readonly seed: string;
  // Test ids (target/suite) to run whatever changed, such as recent failures on the default branch.
  readonly always: ReadonlyArray<string>;
  // Workflow files that run tests; changing one runs everything.
  readonly testWorkflows: ReadonlySet<string>;
}

export const defaultOptions: Options = {
  // Two references reach a type through one helper, which covers most real dependencies without
  // pulling in half the app.
  depth: 2,
  // Beyond this a change is a refactoring whose reach references do not tell.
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
  // Every test runs; `reason` names the change that made it so.
  readonly all: boolean;
  readonly reason: string;
  readonly changed: number;
  readonly files: ReadonlyArray<TestFile>;
  // Test targets with at least one test file, so callers can skip the ones nothing selected.
  readonly targets: ReadonlyArray<string>;
  // `target/suite` ids, as -only-testing takes them.
  readonly ids: ReadonlyArray<string>;
  readonly selectedTests: number;
  readonly totalTests: number;
  // Why each selected file runs: a changed file it reaches, "changed", "sample", "always", "ui".
  readonly why: ReadonlyMap<string, string>;
}

// Changes that can alter any test: project and package manifests, build settings, toolchain pins.
const RUN_ALL: ReadonlyArray<RegExp> = [
  /(^|\/)project\.yml$/,
  /(^|\/)Project\.swift$/,
  /(^|\/)Package\.(swift|resolved)$/,
  /(^|\/)Package@swift-[\d.]+\.swift$/,
  /\.xcconfig$/,
  /\.pbxproj$/,
  /\.xcscheme$/,
  /\.xctestplan$/,
  /\.entitlements$/,
  /(^|\/)Info\.plist$/,
  /(^|\/)\.xcode-version$/,
  /(^|\/)\.swift-version$/,
];

const ROOT_MARKERS = [
  /(^|\/)Package\.swift$/,
  /(^|\/)project\.yml$/,
  /(^|\/)Project\.swift$/,
  /\.xcodeproj\/project\.pbxproj$/,
];

// Paths that are never build inputs, wherever they are.
const NEVER: ReadonlyArray<RegExp> = [
  /\.md$/i,
  /(^|\/)(LICENSE|CODEOWNERS)$/,
  /(^|\/)\.gitignore$/,
  /(^|\/)\.swiftlint\.yml$/,
  /(^|\/)\.swiftformat$/,
];

const XCODEGEN_SPEC = /(^|\/)project\.yml$/;
const PACKAGE_MANIFEST = /(^|\/)Package\.swift$/;
const TEST_DIRECTORY = /Tests$/;

const matchesAny = (patterns: ReadonlyArray<RegExp>, path: string) =>
  patterns.some((pattern) => pattern.test(path));

// "." for the repository's root directory, as "" so prefixes compare.
const directoryOf = (path: string) => (dirname(path) === "." ? "" : dirname(path));

// The directory a root marker stands for: a .xcodeproj's parent for its project.pbxproj.
const rootOf = (marker: string) =>
  directoryOf(marker.endsWith("project.pbxproj") ? dirname(marker) : marker);

// Directories that hold a project or package: Swift files and resources below them are inputs.
export const projectRoots = (paths: ReadonlyArray<string>): Array<string> => {
  const markers = paths.filter((path) => matchesAny(ROOT_MARKERS, path));
  return Arr.dedupe(markers.map(rootOf)).sort();
};

const isUnder = (root: string, path: string) => root === "" || path.startsWith(`${root}/`);

export const underRoot = (roots: ReadonlyArray<string>, path: string) =>
  roots.some((root) => isUnder(root, path));

const PBXPROJ = /\.xcodeproj\/project\.pbxproj$/;

const nearestRoot = (roots: ReadonlyArray<string>, path: string) =>
  roots.filter((root) => isUnder(root, path)).sort((a, b) => b.length - a.length)[0];

const isDefined = <A>(value: A | undefined): value is A => value !== undefined;

// The project.pbxproj texts of a root that only Xcode projects stand for, from both versions;
// null for a package or XcodeGen root, or when a project file could not be read.
const xcodeprojTexts = (base: Tree, head: Tree, root: string): Array<string> | null => {
  const markers = Arr.dedupe([...base.paths, ...head.paths]).filter(
    (path) => matchesAny(ROOT_MARKERS, path) && rootOf(path) === root,
  );
  if (markers.length === 0 || !markers.every((path) => PBXPROJ.test(path))) return null;
  const texts = markers.map((path) =>
    [base.manifests?.get(path), head.manifests?.get(path)].filter(isDefined),
  );
  if (texts.some((versions) => versions.length === 0)) return null;
  return texts.flat();
};

// False for a file no target can read: not Swift, below an Xcode project's root, and in a
// top-level entry the project files never name. Swift files are left to the reference graph.
const projectInput = (base: Tree, head: Tree, roots: ReadonlyArray<string>) => (path: string) => {
  if (path.endsWith(".swift")) return true;
  const root = nearestRoot(roots, path);
  if (root === undefined) return true;
  const texts = xcodeprojTexts(base, head, root);
  return texts === null || namedByProjects(root, path, texts);
};

// The directories above a path, nearest first, up to (not including) the repository's root.
const ancestors = (path: string): Array<string> => {
  const dirs: Array<string> = [];
  let dir = dirname(path);
  while (dir !== "." && dir !== "") {
    dirs.push(dir);
    dir = dirname(dir);
  }
  return dirs;
};

// A test file's target: the nearest directory named like one (`…Tests`), unless configured.
export const targetOf = (path: string, targets: ReadonlyMap<string, string>): string => {
  for (const dir of ancestors(path)) {
    const named = targets.get(dir);
    if (named) return named;
    if (TEST_DIRECTORY.test(basename(dir))) return basename(dir);
  }
  return basename(dirname(path));
};

const testDirOf = (path: string, targets: ReadonlyMap<string, string>): string | null => {
  const isTestDir = (dir: string) => targets.has(dir) || TEST_DIRECTORY.test(basename(dir));
  return ancestors(path).find(isTestDir) ?? null;
};

type Graph = Map<string, Set<string>>;

const addEdge = (graph: Graph, from: string, to: string) => {
  const targets = graph.get(from) ?? new Set<string>();
  targets.add(to);
  graph.set(from, targets);
};

const swiftFilesOf = (trees: ReadonlyArray<Tree>) => trees.flatMap((tree) => [...tree.swift]);

// Type name → the files that declare it, or extend a type the repository declares.
const typeOwners = (files: ReadonlyArray<readonly [string, SwiftFacts]>): Graph => {
  const owners: Graph = new Map();
  for (const [path, facts] of files) {
    for (const type of facts.declares) addEdge(owners, type, path);
  }
  for (const [path, facts] of files) {
    const declaredHere = facts.extends.filter((type) => owners.has(type));
    for (const type of declaredHere) addEdge(owners, type, path);
  }
  return owners;
};

const mentionedFiles = (path: string, facts: SwiftFacts, owners: Graph) => {
  const owning = facts.mentions.flatMap((type) => [...(owners.get(type) ?? [])]);
  return new Set(owning.filter((owner) => owner !== path));
};

// Edges from each Swift file to the files declaring or extending a type it mentions. Types are
// matched by name; extensions count only for types the repository declares, so `extension View`
// does not tie every view to every other.
export const referenceGraph = (trees: ReadonlyArray<Tree>): Map<string, Set<string>> => {
  const files = swiftFilesOf(trees);
  const owners = typeOwners(files);
  const edges: Graph = new Map();
  for (const [path, facts] of files) {
    const known = edges.get(path) ?? new Set<string>();
    for (const target of mentionedFiles(path, facts, owners)) known.add(target);
    edges.set(path, known);
  }
  return edges;
};

// The files `from` reaches in at most `depth` edges, itself included.
const reachWithin = (
  edges: ReadonlyMap<string, ReadonlySet<string>>,
  from: string,
  depth: number,
): Set<string> => {
  const seen = new Set([from]);
  let frontier = [from];
  for (let hop = 0; hop < depth && frontier.length > 0; hop++) {
    const next = frontier.flatMap((file) => [...(edges.get(file) ?? [])]);
    const fresh = Arr.dedupe(next.filter((file) => !seen.has(file)));
    for (const file of fresh) seen.add(file);
    frontier = fresh;
  }
  return seen;
};

// A sha256 word divided by this is uniform in [0, 1).
const UINT32_RANGE = 0x1_0000_0000;

const sampled = (seed: string, path: string, share: number) => {
  if (share <= 0) return false;
  const word = createHash("sha256").update(`${seed}\0${path}`).digest().readUInt32BE(0);
  return word / UINT32_RANGE < share;
};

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

interface Context {
  readonly changed: ReadonlyArray<string>;
  readonly testFiles: ReadonlyArray<TestFile>;
  readonly targets: ReadonlyArray<string>;
}

const everything = (context: Context, reason: string): Selection => ({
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

const some = (context: Context, reason: string, why: ReadonlyMap<string, string>): Selection => {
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

// What the changed manifests and test workflows allow: a reason to run everything, or the test
// targets a project.yml change confined to target blocks narrows to (and their dependents).
type ManifestOutcome =
  | { readonly runAll: string }
  | {
      readonly runAll?: undefined;
      // Test target → why it runs.
      readonly projectTests: ReadonlyMap<string, string>;
      // The project.yml files whose change was narrowed.
      readonly narrowed: ReadonlySet<string>;
    };

const manifestChanges = (
  base: Tree,
  head: Tree,
  relevant: ReadonlyArray<string>,
  options: Options,
): ManifestOutcome => {
  const projectTests = new Map<string, string>();
  const narrowed = new Set<string>();
  const runsAll = (path: string) => matchesAny(RUN_ALL, path) || options.testWorkflows.has(path);
  for (const path of relevant.filter(runsAll)) {
    const before = XCODEGEN_SPEC.test(path) ? base.manifests?.get(path) : undefined;
    const after = before === undefined ? undefined : head.manifests?.get(path);
    if (before === undefined || after === undefined) return { runAll: `${path} changed` };
    const change = projectChange(before, after);
    if (change.all) return { runAll: `${path} changed (${change.reason})` };
    narrowed.add(path);
    const why = `${path}: ${change.changed.join(", ")} changed`;
    for (const test of change.tests.filter((target) => !projectTests.has(target))) {
      projectTests.set(test, why);
    }
  }
  return { projectTests, narrowed };
};

// A reason to run everything after the manifests: a narrowed target without test files, too many
// changes, or a changed resource outside test directories.
const runAllReason = (
  context: Context,
  projectTests: ReadonlyMap<string, string>,
  relevant: ReadonlyArray<string>,
  inputs: ReadonlyArray<string>,
  options: Options,
): string | undefined => {
  const missing = [...projectTests.keys()].find((target) => !context.targets.includes(target));
  if (missing) {
    const manifest = [...projectTests.values()][0]!.split(":")[0];
    return `${manifest} changed (test target ${missing} has no test files to select)`;
  }
  if (relevant.length > options.maxFiles) {
    return `${relevant.length} files changed (more than ${options.maxFiles})`;
  }
  const isResource = (path: string) =>
    !path.endsWith(".swift") && testDirOf(path, options.targets) === null;
  const shared = inputs.find(isResource);
  if (shared) return `${shared} changed (a resource, which references cannot follow)`;
  return undefined;
};

// Why a test file runs because of the change itself, or undefined.
const changeReason = (
  file: TestFile,
  changedSwift: ReadonlySet<string>,
  fixtureDirs: ReadonlySet<string | null>,
  reach: (path: string) => ReadonlySet<string>,
  appChanged: boolean,
  options: Options,
): string | undefined => {
  if (changedSwift.has(file.path)) return "changed";
  if (fixtureDirs.has(testDirOf(file.path, options.targets))) return "fixtures changed";
  // A UI test names accessibility identifiers, not types: any app change may reach it.
  if (file.ui) return appChanged ? "ui" : undefined;
  return [...reach(file.path)].find((path) => changedSwift.has(path));
};

// Why a test file runs although the change does not reach it: its target's project.yml changed,
// it is to run always, or the sample picked it.
const extraReason = (
  file: TestFile,
  projectTests: ReadonlyMap<string, string>,
  always: ReadonlySet<string>,
  options: Options,
): string | undefined => {
  const fromProject = projectTests.get(file.target);
  if (fromProject) return fromProject;
  const isAlways = (suite: string) =>
    always.has(`${file.target}/${suite}`) || always.has(file.target);
  if (file.suites.some(isAlways)) return "always";
  if (sampled(options.seed, file.path, options.sample)) return "sample";
  return undefined;
};

const reasonsWhy = (
  base: Tree,
  head: Tree,
  context: Context,
  inputs: ReadonlyArray<string>,
  projectTests: ReadonlyMap<string, string>,
  options: Options,
) => {
  const isSwift = (path: string) => path.endsWith(".swift");
  const changedSwift = new Set(inputs.filter(isSwift));
  const resources = inputs.filter((path) => !isSwift(path));
  const fixtureDirs = new Set(resources.map((path) => testDirOf(path, options.targets)));
  const edges = referenceGraph([base, head]);
  const reach = (path: string) => reachWithin(edges, path, options.depth);
  const appChanged = [...changedSwift].some((path) => testDirOf(path, options.targets) === null);
  const why = new Map<string, string>();
  for (const file of context.testFiles) {
    const reason = changeReason(file, changedSwift, fixtureDirs, reach, appChanged, options);
    if (reason) why.set(file.path, reason);
  }
  const always = new Set(options.always);
  for (const file of context.testFiles.filter((test) => !why.has(test.path))) {
    const reason = extraReason(file, projectTests, always, options);
    if (reason) why.set(file.path, reason);
  }
  return { why, changedSwift };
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
  !matchesAny(NEVER, path) && !matchesAny(options.ignore, path);

// Which tests a change can reach. `head` is the changed version, `base` the version it changes;
// both feed the reference graph so that removed references count too.
export const select = (
  base: Tree,
  head: Tree,
  changed: ReadonlyArray<string>,
  options: Options = defaultOptions,
): Selection => {
  const testFiles = testFilesOf(head, options);
  const context: Context = { changed, testFiles, targets: targetsOf(testFiles) };
  const relevant = changed.filter(isRelevant(options));
  const manifests = manifestChanges(base, head, relevant, options);
  if (manifests.runAll !== undefined) return everything(context, manifests.runAll);
  const roots = projectRoots([...base.paths, ...head.paths]);
  const builds = projectInput(base, head, roots);
  const inputs = relevant.filter(
    (path) => underRoot(roots, path) && !manifests.narrowed.has(path) && builds(path),
  );
  const { projectTests } = manifests;
  const runAll = runAllReason(context, projectTests, relevant, inputs, options);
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

// Which test targets xcodebuild may name (the scheme's, schemeTargets in Schemes.ts), and which
// selected targets are Swift package test targets that `swift test` runs instead.
export interface XcodeScope {
  readonly targets: ReadonlySet<string> | null;
  // Every test target the project declares, in any scheme: a selected one the scheme does not
  // hold (UI tests in a scheme of their own) is another scheme's to run, not a reason to run all.
  readonly projectTargets?: ReadonlySet<string> | null;
  // Test directories below a Package.swift (and no project.yml or .xcodeproj nearer).
  readonly packageTarget: (target: string) => boolean;
}

export interface XcodebuildSelection {
  // all: run every test of the scheme; none: the selection holds none of the scheme's tests.
  readonly tests: "all" | "some" | "none";
  readonly args: Array<string>;
  // Why xcodebuild runs everything although the selection did not.
  readonly reason: string | null;
}

const targetOfId = (id: string) => id.slice(0, id.indexOf("/"));
const onlyTesting = (ids: ReadonlyArray<string>) => ids.map((id) => `-only-testing:${id}`);
const skipTesting = (targets: ReadonlyArray<string>) =>
  targets.map((target) => `-skip-testing:${target}`);

const runsEverything = (reason: string | null): XcodebuildSelection => ({
  tests: "all",
  args: [],
  reason,
});

// Without a scheme: -only-testing per suite, or -skip-testing per target when nothing runs.
const unscopedSelection = (s: Selection): XcodebuildSelection => {
  if (s.ids.length === 0) return { tests: "none", args: skipTesting(s.targets), reason: null };
  return { tests: "some", args: onlyTesting(s.ids), reason: null };
};

// xcodebuild arguments for a selection: nothing when everything runs, one -only-testing per suite
// of the scheme's targets otherwise, and -skip-testing for each of the scheme's targets when the
// selection holds none of them. A selected target of the project that the scheme does not hold is
// left to the scheme that does. One that is neither the project's nor a package's (a test
// directory not named after its target) runs everything rather than guess.
export const xcodebuildSelection = (s: Selection, scope?: XcodeScope): XcodebuildSelection => {
  if (s.all) return runsEverything(null);
  if (!scope) return unscopedSelection(s);
  const scheme = scope.targets;
  if (!scheme) return runsEverything("the scheme's test targets are unknown");
  const selectedTargets = Arr.dedupe(s.ids.map(targetOfId));
  const known = (target: string) =>
    scheme.has(target) || scope.packageTarget(target) || !!scope.projectTargets?.has(target);
  const unknown = selectedTargets.find((target) => !known(target));
  if (unknown) return runsEverything(`${unknown} is not a test target of the scheme`);
  const ids = s.ids.filter((id) => scheme.has(targetOfId(id)));
  if (ids.length === 0) {
    return { tests: "none", args: skipTesting([...scheme].sort()), reason: null };
  }
  return { tests: "some", args: onlyTesting(ids), reason: null };
};

export const xcodebuildArgs = (s: Selection, scope?: XcodeScope): Array<string> =>
  xcodebuildSelection(s, scope).args;

// A test directory is a package's when the nearest project or package root above it holds a
// Package.swift.
export const packageTargets = (
  paths: ReadonlyArray<string>,
  files: ReadonlyArray<TestFile>,
): ((target: string) => boolean) => {
  const roots = projectRoots(paths);
  const packages = new Set(paths.filter((path) => PACKAGE_MANIFEST.test(path)).map(directoryOf));
  const longestFirst = [...roots].sort((a, b) => b.length - a.length);
  const inPackage = (path: string) => {
    const nearest = longestFirst.find((root) => isUnder(root, path));
    return nearest !== undefined && packages.has(nearest);
  };
  const pathsByTarget = Arr.groupBy(files, (file) => file.target);
  return (target) => {
    const own = pathsByTarget[target] ?? [];
    return own.length > 0 && own.every((file) => inPackage(file.path));
  };
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `Target.Suite/` for a suite, `Target.function(` for a free test function (`function()`).
const filterOf = (id: string) => {
  const separator = id.indexOf("/");
  const target = escapeRegex(id.slice(0, separator));
  const suite = id.slice(separator + 1);
  if (suite.endsWith("()")) return `^${target}\\.${escapeRegex(suite.slice(0, -2))}\\(`;
  return `^${target}\\.${escapeRegex(suite)}/`;
};

// A `swift test --filter` pattern (matched against `Target.Suite/test`). Null when everything runs.
export const swiftFilter = (s: Selection): string | null => {
  if (s.all) return null;
  if (s.ids.length === 0) return "^$";
  return s.ids.map(filterOf).join("|");
};
