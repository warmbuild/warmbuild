import { join } from "node:path";
import { Array as Arr, Effect } from "effect";
import { findDirs } from "./catalogs.ts";
import { home, runnerTemp } from "@warmbuild/core/environment-variables";
import { modifiedAt, namesIn, realPathIfPresent } from "@warmbuild/core/files";

// Where Xcode wrote a job's build logs and result bundles: DerivedData directories (those with
// Logs/Build, Logs/Test or Logs/Package) below the roots, and result bundles written with
// -resultBundlePath anywhere near them.

// DerivedData's own subdirectories that never hold logs or bundles, and hold many files.
const SKIP = new Set([
  ".git",
  "node_modules",
  "Intermediates.noindex",
  "Products",
  "SourcePackages",
  "Index.noindex",
  "ModuleCache.noindex",
  "CompilationCache.noindex",
  "SDKStatCaches.noindex",
  "Data",
]);
// <root>/DerivedData/<project>-<hash>/Logs is three levels down; one more for a custom path.
const MAX_LOGS_DEPTH = 4;
const MAX_LOGS_DIRS = 100;
// -resultBundlePath points next to the checkout or into RUNNER_TEMP, rarely deeper.
const MAX_BUNDLE_DEPTH = 3;
const MAX_BUNDLES_FOUND = 50;
// The report reads the newest of these; a job rarely runs more.
const MAX_BUILD_LOGS = 12;
const MAX_RESULT_BUNDLES = 10;
const LOG_KINDS = ["Build", "Test", "Package"];

// The runner's temporary directory, Xcode's default DerivedData, and the checkout.
export const defaultRoots = Effect.fn("defaultRoots")(function* (workspace: string) {
  const temporary = yield* runnerTemp;
  const homeDir = yield* home;
  const xcodeDefault = homeDir ? join(homeDir, "Library/Developer/Xcode/DerivedData") : undefined;
  return [temporary, xcodeDefault, workspace].filter((root): root is string => !!root);
});

const realPath = (path: string) => Effect.map(realPathIfPresent(path), (real) => real ?? path);

const hasLogs = (logs: string) =>
  Effect.map(namesIn(logs), (names) => LOG_KINDS.some((kind) => names.includes(kind)));

// DerivedData directories below the roots, each once.
export const findDerivedData = Effect.fn("findDerivedData")(function* (
  roots: ReadonlyArray<string>,
) {
  const found: Array<string> = [];
  for (const root of roots) {
    const logsDirs = yield* findDirs(root, "Logs", {
      maxDepth: MAX_LOGS_DEPTH,
      skip: SKIP,
      limit: MAX_LOGS_DIRS,
    });
    for (const logs of logsDirs) {
      if (yield* hasLogs(logs)) found.push(yield* realPath(join(logs, "..")));
    }
  }
  return Arr.dedupe(found);
});

interface Dated {
  readonly path: string;
  readonly modified: number;
}

const dated = (paths: ReadonlyArray<string>) =>
  Effect.forEach(paths, (path) =>
    Effect.map(modifiedAt(path), (modified): Dated => ({ path, modified })),
  );

const filesIn = (dir: string, extension: string) =>
  Effect.map(namesIn(dir), (names) =>
    names.filter((name) => name.endsWith(extension)).map((name) => join(dir, name)),
  );

// The activity logs of one kind (Logs/Build, Logs/Package) written since `since`.
export const activityLogs = Effect.fn("activityLogs")(function* (
  derived: ReadonlyArray<string>,
  kind: "Build" | "Package",
  since: number,
) {
  const files = yield* Effect.forEach(derived, (dir) =>
    filesIn(join(dir, "Logs", kind), ".xcactivitylog"),
  );
  const withTimes = yield* dated(files.flat());
  return withTimes.filter((file) => file.modified >= since);
});

// The build logs written since `since`, oldest first, the newest MAX_BUILD_LOGS.
export const recentBuildLogs = Effect.fn("recentBuildLogs")(function* (
  derived: ReadonlyArray<string>,
  since: number,
) {
  const logs = yield* activityLogs(derived, "Build", since);
  return logs
    .sort((a, b) => a.modified - b.modified)
    .slice(-MAX_BUILD_LOGS)
    .map((log) => log.path);
});

const bundlesBelow = (roots: ReadonlyArray<string>) =>
  Effect.forEach(roots, (root) =>
    findDirs(root, ".xcresult", {
      maxDepth: MAX_BUNDLE_DEPTH,
      skip: SKIP,
      limit: MAX_BUNDLES_FOUND,
    }),
  );

// Result bundles written since `since`, in Logs/Test or below the roots: newest first, so a short
// budget goes to the last test run.
export const recentResultBundles = Effect.fn("recentResultBundles")(function* (
  derived: ReadonlyArray<string>,
  roots: ReadonlyArray<string>,
  since: number,
) {
  const inLogs = yield* Effect.forEach(derived, (dir) =>
    filesIn(join(dir, "Logs/Test"), ".xcresult"),
  );
  const below = yield* bundlesBelow(roots);
  const bundles = Arr.dedupe(yield* Effect.forEach([...inLogs.flat(), ...below.flat()], realPath));
  const withTimes = yield* dated(bundles);
  return withTimes
    .filter((bundle) => bundle.modified >= since)
    .sort((a, b) => b.modified - a.modified)
    .slice(0, MAX_RESULT_BUNDLES)
    .map((bundle) => bundle.path);
});

// Build/Products of each DerivedData directory.
export const productsDirs = (derived: ReadonlyArray<string>) =>
  derived.map((dir) => join(dir, "Build/Products"));
