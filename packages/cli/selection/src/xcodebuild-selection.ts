import { Array as Arr } from "effect";
import { directoryOf, isUnder, projectRoots } from "./project/roots.ts";
import type { Selection, TestFile } from "./select.ts";

export interface XcodeScope {
  readonly targets: ReadonlySet<string> | null;
  // A selected target the scheme does not hold (UI tests in a scheme of their own) is another
  // scheme's to run, not a reason to run all.
  readonly projectTargets?: ReadonlySet<string> | null;
  readonly packageTarget: (target: string) => boolean;
}

export interface XcodebuildSelection {
  readonly tests: "all" | "some" | "none";
  readonly args: Array<string>;
  readonly reason: string | null;
}

const PACKAGE_MANIFEST = /(^|\/)Package\.swift$/;

const targetOfId = (id: string) => id.slice(0, id.indexOf("/"));
const onlyTesting = (ids: ReadonlyArray<string>) => ids.map((id) => `-only-testing:${id}`);
const skipTesting = (targets: ReadonlyArray<string>) =>
  targets.map((target) => `-skip-testing:${target}`);

const runsEverything = (reason: string | null): XcodebuildSelection => ({
  tests: "all",
  args: [],
  reason,
});

const unscopedSelection = (s: Selection): XcodebuildSelection => {
  if (s.ids.length === 0) return { tests: "none", args: skipTesting(s.targets), reason: null };
  return { tests: "some", args: onlyTesting(s.ids), reason: null };
};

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
