import { createHash } from "node:crypto";
import { matchesAny } from "./project/roots.ts";
import { reachWithin, referenceGraph } from "./reference-graph.ts";
import type { Options, SelectionContext, TestFile, Tree } from "./select.ts";
import { testDirOf } from "./test-targets.ts";
import { PACKAGE_MANIFEST, packageChange } from "./project/package-manifest.ts";
import { type ProjectChange, projectChange } from "./project/xcode-gen.ts";

const RUN_ALL: ReadonlyArray<RegExp> = [
  /(^|\/)project\.yml$/,
  /(^|\/)Project\.swift$/,
  /(^|\/)Package\.resolved$/,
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

const XCODEGEN_SPEC = /(^|\/)project\.yml$/;

const isSwift = (path: string) => path.endsWith(".swift");

const UINT32_RANGE = 0x1_0000_0000;

const sampled = (seed: string, path: string, share: number) => {
  if (share <= 0) return false;
  const word = createHash("sha256").update(`${seed}\0${path}`).digest().readUInt32BE(0);
  return word / UINT32_RANGE < share;
};

type ManifestOutcome =
  | { readonly runAll: string }
  | {
      readonly runAll?: undefined;
      readonly projectTests: ReadonlyMap<string, string>;
      readonly narrowed: ReadonlySet<string>;
    };

const runAllMessage = (path: string, reason: string) =>
  reason === "" ? `${path} changed` : `${path} changed (${reason})`;

const specChange = (path: string, base: Tree, head: Tree): ProjectChange => {
  const before = base.manifests?.get(path);
  const after = head.manifests?.get(path);
  if (before === undefined || after === undefined) return { all: true, reason: "" };
  return projectChange(before, after);
};

const changeOf = (path: string, base: Tree, head: Tree, options: Options): ProjectChange => {
  if (PACKAGE_MANIFEST.test(path)) return packageChange(path, base, head, options);
  if (XCODEGEN_SPEC.test(path)) return specChange(path, base, head);
  return { all: true, reason: "" };
};

export const manifestChanges = (
  base: Tree,
  head: Tree,
  relevant: ReadonlyArray<string>,
  options: Options,
): ManifestOutcome => {
  const projectTests = new Map<string, string>();
  const narrowed = new Set<string>();
  const runsAll = (path: string) =>
    matchesAny(RUN_ALL, path) || PACKAGE_MANIFEST.test(path) || options.testWorkflows.has(path);
  for (const path of relevant.filter(runsAll)) {
    const change = changeOf(path, base, head, options);
    if (change.all) return { runAll: runAllMessage(path, change.reason) };
    narrowed.add(path);
    const why = `${path}: ${change.changed.join(", ")} changed`;
    for (const test of change.tests.filter((target) => !projectTests.has(target))) {
      projectTests.set(test, why);
    }
  }
  return { projectTests, narrowed };
};

export const runAllReason = (
  context: SelectionContext,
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

export const reasonsWhy = (
  base: Tree,
  head: Tree,
  context: SelectionContext,
  inputs: ReadonlyArray<string>,
  projectTests: ReadonlyMap<string, string>,
  options: Options,
) => {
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
