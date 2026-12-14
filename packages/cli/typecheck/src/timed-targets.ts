import { dirname } from "node:path";
import { Effect } from "effect";
import { withCheckoutFiles } from "@warmbuild/core/checkout-files";
import { gitIfSucceeds } from "@warmbuild/selection/git/git-command";
import { isSwiftSource } from "./changed-swift.ts";
import { type TargetIndex, targetIndex } from "./targets.ts";

const WARNINGS_AS_ERRORS = /-warnings-as-errors\b|treatAllWarnings\s*\(\s*as\s*:\s*\.error/;
const BUILD_SETTINGS_FILE = /(^|\/)(Package\.swift|project\.yml|project\.pbxproj)$|\.xcconfig$/;

export interface Checkout {
  readonly paths: ReadonlyArray<string>;
  readonly index: TargetIndex;
  readonly warningsAsErrorsFiles: ReadonlyArray<string>;
}

const nulSeparated = (text: string | null) => (text ?? "").split("\0").filter(Boolean);

export const readCheckout = (repo: string) =>
  Effect.gen(function* () {
    const listed = yield* gitIfSucceeds(repo, ["ls-files", "-z"]);
    const paths = nulSeparated(listed);
    const settingsFiles = paths.filter((path) => BUILD_SETTINGS_FILE.test(path));
    return yield* withCheckoutFiles(repo, settingsFiles, (read): Checkout => {
      const warningsAsErrorsFiles = settingsFiles.filter((path) =>
        WARNINGS_AS_ERRORS.test(read(path) ?? ""),
      );
      return { paths, index: targetIndex(paths, read), warningsAsErrorsFiles };
    });
  });

export const directoryOf = (path: string) => (dirname(path) === "." ? "" : dirname(path));

const inDirectory = (directory: string, path: string) =>
  directory === "" || path.startsWith(`${directory}/`);

export const changedTargets = (
  swift: ReadonlyArray<string>,
  index: TargetIndex,
  strictPackages: ReadonlyArray<string>,
) => {
  const targets = new Set<string>();
  const unmapped: Array<string> = [];
  for (const file of swift) {
    if (strictPackages.some((directory) => inDirectory(directory, file))) continue;
    const fileTargets = index.targetsOf(file);
    if (fileTargets.length === 0) unmapped.push(file);
    for (const target of fileTargets) targets.add(target);
  }
  return { targets, unmapped };
};

export const unchangedFilesPerTarget = (
  checkout: Checkout,
  swift: ReadonlyArray<string>,
  targets: ReadonlySet<string>,
) => {
  const changed = new Set(swift);
  const counts = new Map<string, number>();
  const unchanged = checkout.paths.filter((path) => isSwiftSource(path) && !changed.has(path));
  for (const path of unchanged) {
    const timed = checkout.index.targetsOf(path).filter((target) => targets.has(target));
    for (const target of timed) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return counts;
};
