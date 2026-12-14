import { join } from "node:path";
import { Array as Arr, Effect, Order } from "effect";
import { findDirs } from "./catalogs.ts";
import { home, runnerTemp } from "@warmbuild/core/environment-variables";
import { modifiedAt, namesIn, realPathIfPresent } from "@warmbuild/core/files";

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
const MAX_LOGS_DEPTH = 4;
const MAX_LOGS_DIRS = 100;
const MAX_BUNDLE_DEPTH = 3;
const MAX_BUNDLES_FOUND = 50;
const MAX_BUILD_LOGS = 12;
const MAX_RESULT_BUNDLES = 10;
const LOG_KINDS = ["Build", "Test", "Package"];

export const defaultRoots = Effect.fn("defaultRoots")(function* (workspace: string) {
  const temporary = yield* runnerTemp;
  const homeDir = yield* home;
  const xcodeDefault = homeDir ? join(homeDir, "Library/Developer/Xcode/DerivedData") : undefined;
  return [temporary, xcodeDefault, workspace].filter((root): root is string => !!root);
});

const realPath = (path: string) => Effect.map(realPathIfPresent(path), (real) => real ?? path);

const hasLogs = (logs: string) =>
  Effect.map(namesIn(logs), (names) => LOG_KINDS.some((kind) => names.includes(kind)));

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
      const present = yield* hasLogs(logs);
      if (!present) continue;
      const derived = yield* realPath(join(logs, ".."));
      found.push(derived);
    }
  }
  return Arr.dedupe(found);
});

interface Dated {
  readonly path: string;
  readonly modified: number;
}

const oldestFirst = Order.mapInput(Order.Number, (file: Dated) => file.modified);

const dated = (paths: ReadonlyArray<string>) =>
  Effect.forEach(paths, (path) =>
    Effect.map(modifiedAt(path), (modified): Dated => ({ path, modified })),
  );

const filesIn = (dir: string, extension: string) =>
  Effect.map(namesIn(dir), (names) =>
    names.filter((name) => name.endsWith(extension)).map((name) => join(dir, name)),
  );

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

export const recentBuildLogs = Effect.fn("recentBuildLogs")(function* (
  derived: ReadonlyArray<string>,
  since: number,
) {
  const logs = yield* activityLogs(derived, "Build", since);
  return Arr.sort(logs, oldestFirst)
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

// Newest first, so a short budget goes to the last test run.
export const recentResultBundles = Effect.fn("recentResultBundles")(function* (
  derived: ReadonlyArray<string>,
  roots: ReadonlyArray<string>,
  since: number,
) {
  const inLogs = yield* Effect.forEach(derived, (dir) =>
    filesIn(join(dir, "Logs/Test"), ".xcresult"),
  );
  const below = yield* bundlesBelow(roots);
  const resolved = yield* Effect.forEach([...inLogs.flat(), ...below.flat()], realPath);
  const withTimes = yield* dated(Arr.dedupe(resolved));
  const recent = withTimes.filter((bundle) => bundle.modified >= since);
  return Arr.sort(recent, Order.flip(oldestFirst))
    .slice(0, MAX_RESULT_BUNDLES)
    .map((bundle) => bundle.path);
});

export const productsDirs = (derived: ReadonlyArray<string>) =>
  derived.map((dir) => join(dir, "Build/Products"));
