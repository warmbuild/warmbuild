import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import type { SwiftFacts } from "./SwiftSource.ts";
import { projectChange } from "./XcodeGen.ts";

// One version of the repository as selection sees it: every tracked path, and the facts of each
// Swift file below a project or package root.
export interface Tree {
  readonly paths: ReadonlyArray<string>;
  readonly swift: ReadonlyMap<string, SwiftFacts>;
  // The text of each XcodeGen project.yml, so a change confined to target blocks can be narrowed.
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

const ROOT_MARKERS = [/(^|\/)Package\.swift$/, /(^|\/)project\.yml$/, /(^|\/)Project\.swift$/, /\.xcodeproj\/project\.pbxproj$/];

// Paths that are never build inputs, wherever they are.
const NEVER: ReadonlyArray<RegExp> = [/\.md$/i, /(^|\/)(LICENSE|CODEOWNERS)$/, /(^|\/)\.gitignore$/, /(^|\/)\.swiftlint\.yml$/, /(^|\/)\.swiftformat$/];

// Directories that hold a project or package: Swift files and resources below them are inputs.
export const projectRoots = (paths: ReadonlyArray<string>): Array<string> => {
  const roots = new Set<string>();
  for (const p of paths) {
    if (!ROOT_MARKERS.some((r) => r.test(p))) continue;
    const dir = p.endsWith("project.pbxproj") ? dirname(dirname(p)) : dirname(p);
    roots.add(dir === "." ? "" : dir);
  }
  return [...roots].sort();
};

export const underRoot = (roots: ReadonlyArray<string>, path: string) => roots.some((r) => r === "" || path.startsWith(`${r}/`));

// A test file's target: the nearest directory named like one (`…Tests`), unless configured.
export const targetOf = (path: string, targets: ReadonlyMap<string, string>): string => {
  for (let dir = dirname(path); dir !== "." && dir !== ""; dir = dirname(dir)) {
    const named = targets.get(dir);
    if (named) return named;
    if (/Tests$/.test(basename(dir))) return basename(dir);
  }
  return basename(dirname(path));
};

const testDirOf = (path: string, targets: ReadonlyMap<string, string>): string | null => {
  for (let dir = dirname(path); dir !== "." && dir !== ""; dir = dirname(dir)) {
    if (targets.has(dir) || /Tests$/.test(basename(dir))) return dir;
  }
  return null;
};

// Edges from each Swift file to the files declaring or extending a type it mentions. Types are
// matched by name; extensions count only for types the repository declares, so `extension View`
// does not tie every view to every other.
export const referenceGraph = (trees: ReadonlyArray<Tree>): Map<string, Set<string>> => {
  const owners = new Map<string, Set<string>>();
  const own = (type: string, path: string) => {
    let set = owners.get(type);
    if (!set) owners.set(type, (set = new Set()));
    set.add(path);
  };
  for (const tree of trees) for (const [path, f] of tree.swift) for (const t of f.declares) own(t, path);
  for (const tree of trees) for (const [path, f] of tree.swift) for (const t of f.extends) if (owners.has(t)) own(t, path);
  const edges = new Map<string, Set<string>>();
  for (const tree of trees) {
    for (const [path, f] of tree.swift) {
      let out = edges.get(path);
      if (!out) edges.set(path, (out = new Set()));
      for (const m of f.mentions) for (const o of owners.get(m) ?? []) if (o !== path) out.add(o);
    }
  }
  return edges;
};

const reachWithin = (edges: ReadonlyMap<string, ReadonlySet<string>>, from: string, depth: number): Set<string> => {
  const seen = new Set([from]);
  let frontier = [from];
  for (let hop = 0; hop < depth && frontier.length > 0; hop++) {
    const next: Array<string> = [];
    for (const f of frontier) for (const n of edges.get(f) ?? []) if (!seen.has(n)) (seen.add(n), next.push(n));
    frontier = next;
  }
  return seen;
};

const sampled = (seed: string, path: string, share: number) =>
  share > 0 && createHash("sha256").update(`${seed}\0${path}`).digest().readUInt32BE(0) / 0x1_0000_0000 < share;

const testFilesOf = (head: Tree, options: Options): Array<TestFile> =>
  [...head.swift]
    .filter(([, f]) => f.tests > 0)
    .map(([path, f]) => ({ path, target: targetOf(path, options.targets), suites: f.suites, tests: f.tests, ui: f.ui }))
    .sort((a, b) => a.path.localeCompare(b.path));

const targetsOf = (files: ReadonlyArray<TestFile>) => [...new Set(files.map((t) => t.target))].sort();

// Which tests a change can reach. `head` is the changed version, `base` the version it changes;
// both feed the reference graph so that removed references count too.
export const select = (base: Tree, head: Tree, changed: ReadonlyArray<string>, options: Options = defaultOptions): Selection => {
  const roots = projectRoots([...base.paths, ...head.paths]);
  const testFiles = testFilesOf(head, options);
  const totalTests = testFiles.reduce((a, t) => a + t.tests, 0);
  const targets = targetsOf(testFiles);
  const relevant = changed.filter((p) => !NEVER.some((r) => r.test(p)) && !options.ignore.some((r) => r.test(p)));
  const result = (all: boolean, reason: string, why: Map<string, string>): Selection => {
    const files = all ? testFiles : testFiles.filter((t) => why.has(t.path));
    const ids = all ? [] : [...new Set(files.flatMap((t) => t.suites.map((s) => `${t.target}/${s}`)))].sort();
    return {
      all,
      reason,
      changed: changed.length,
      files,
      targets,
      ids,
      selectedTests: files.reduce((a, t) => a + t.tests, 0),
      totalTests,
      why: all ? new Map() : why,
    };
  };

  // A project.yml whose change stays inside target blocks runs those targets' tests (and their
  // dependents') instead of everything.
  const projectTests = new Map<string, string>();
  const narrowed = new Set<string>();
  for (const p of relevant.filter((p) => RUN_ALL.some((r) => r.test(p)) || options.testWorkflows.has(p))) {
    const before = /(^|\/)project\.yml$/.test(p) ? base.manifests?.get(p) : undefined;
    const after = before === undefined ? undefined : head.manifests?.get(p);
    if (before === undefined || after === undefined) return result(true, `${p} changed`, new Map());
    const change = projectChange(before, after);
    if (change.all) return result(true, `${p} changed (${change.reason})`, new Map());
    narrowed.add(p);
    for (const t of change.tests) if (!projectTests.has(t)) projectTests.set(t, `${p}: ${change.changed.join(", ")} changed`);
  }
  const missing = [...projectTests.keys()].find((t) => !targets.includes(t));
  if (missing) return result(true, `${[...projectTests.values()][0]!.split(":")[0]} changed (test target ${missing} has no test files to select)`, new Map());
  if (relevant.length > options.maxFiles) return result(true, `${relevant.length} files changed (more than ${options.maxFiles})`, new Map());
  const inputs = relevant.filter((p) => underRoot(roots, p) && !narrowed.has(p));
  const shared = inputs.find((p) => !p.endsWith(".swift") && testDirOf(p, options.targets) === null);
  if (shared) return result(true, `${shared} changed (a resource, which references cannot follow)`, new Map());

  const why = new Map<string, string>();
  const changedSwift = new Set(inputs.filter((p) => p.endsWith(".swift")));
  const fixtureDirs = new Set(inputs.filter((p) => !p.endsWith(".swift")).map((p) => testDirOf(p, options.targets)));
  const edges = referenceGraph([base, head]);
  const appChanged = [...changedSwift].some((p) => testDirOf(p, options.targets) === null);
  for (const t of testFiles) {
    if (changedSwift.has(t.path)) why.set(t.path, "changed");
    else if (fixtureDirs.has(testDirOf(t.path, options.targets))) why.set(t.path, "fixtures changed");
    else if (t.ui) {
      // A UI test names accessibility identifiers, not types: any app change may reach it.
      if (appChanged) why.set(t.path, "ui");
    } else {
      const reached = [...reachWithin(edges, t.path, options.depth)].find((p) => changedSwift.has(p));
      if (reached) why.set(t.path, reached);
    }
  }
  for (const t of testFiles) if (!why.has(t.path) && projectTests.has(t.target)) why.set(t.path, projectTests.get(t.target)!);
  const always = new Set(options.always);
  for (const t of testFiles) {
    if (why.has(t.path)) continue;
    if (t.suites.some((s) => always.has(`${t.target}/${s}`) || always.has(t.target))) why.set(t.path, "always");
    else if (sampled(options.seed, t.path, options.sample)) why.set(t.path, "sample");
  }
  const reason = projectTests.size > 0 ? `project targets changed: ${[...projectTests.keys()].join(", ")}` : inputs.length === 0 ? "no project or test file changed" : `${changedSwift.size} Swift file${changedSwift.size === 1 ? "" : "s"} changed`;
  return result(false, reason, why);
};

export const runAll = (head: Tree, reason: string, options: Options = defaultOptions): Selection => {
  const files = testFilesOf(head, options);
  const tests = files.reduce((a, t) => a + t.tests, 0);
  return { all: true, reason, changed: 0, files, targets: targetsOf(files), ids: [], selectedTests: tests, totalTests: tests, why: new Map() };
};

// Which test targets xcodebuild may name (the scheme's, schemeTargets in Schemes.ts), and which
// selected targets are Swift package test targets that `swift test` runs instead.
export interface XcodeScope {
  readonly targets: ReadonlySet<string> | null;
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

// xcodebuild arguments for a selection: nothing when everything runs, one -only-testing per suite of
// the scheme's targets otherwise, and -skip-testing for each of the scheme's targets when the
// selection holds none of them. A selected target that is neither the scheme's nor a package's
// (a test directory not named after its target) runs everything rather than guess.
export const xcodebuildSelection = (s: Selection, scope?: XcodeScope): XcodebuildSelection => {
  if (s.all) return { tests: "all", args: [], reason: null };
  if (!scope) {
    if (s.ids.length === 0) return { tests: "none", args: s.targets.map((t) => `-skip-testing:${t}`), reason: null };
    return { tests: "some", args: s.ids.map((id) => `-only-testing:${id}`), reason: null };
  }
  if (!scope.targets) return { tests: "all", args: [], reason: "the scheme's test targets are unknown" };
  const scheme = scope.targets;
  const targetOfId = (id: string) => id.slice(0, id.indexOf("/"));
  const unknown = [...new Set(s.ids.map(targetOfId))].find((t) => !scheme.has(t) && !scope.packageTarget(t));
  if (unknown) return { tests: "all", args: [], reason: `${unknown} is not a test target of the scheme` };
  const ids = s.ids.filter((id) => scheme.has(targetOfId(id)));
  if (ids.length === 0) return { tests: "none", args: [...scheme].sort().map((t) => `-skip-testing:${t}`), reason: null };
  return { tests: "some", args: ids.map((id) => `-only-testing:${id}`), reason: null };
};

export const xcodebuildArgs = (s: Selection, scope?: XcodeScope): Array<string> => xcodebuildSelection(s, scope).args;

// A test directory is a package's when the nearest project or package root above it holds a
// Package.swift.
export const packageTargets = (paths: ReadonlyArray<string>, files: ReadonlyArray<TestFile>): ((target: string) => boolean) => {
  const roots = projectRoots(paths);
  const packages = new Set(paths.filter((p) => /(^|\/)Package\.swift$/.test(p)).map((p) => (dirname(p) === "." ? "" : dirname(p))));
  const nearest = (path: string) => roots.filter((r) => r === "" || path.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  const byTarget = new Map<string, Array<string>>();
  for (const f of files) byTarget.set(f.target, [...(byTarget.get(f.target) ?? []), f.path]);
  return (target) => {
    const own = byTarget.get(target) ?? [];
    return own.length > 0 && own.every((p) => {
      const root = nearest(p);
      return root !== undefined && packages.has(root);
    });
  };
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A `swift test --filter` pattern (matched against `Target.Suite/test`). Null when everything runs.
export const swiftFilter = (s: Selection): string | null => {
  if (s.all) return null;
  if (s.ids.length === 0) return "^$";
  return s.ids
    .map((id) => {
      const [target, suite] = [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
      return suite.endsWith("()") ? `^${escapeRegex(target)}\\.${escapeRegex(suite.slice(0, -2))}\\(` : `^${escapeRegex(target)}\\.${escapeRegex(suite)}/`;
    })
    .join("|");
};
