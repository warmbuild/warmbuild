import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Array as Arr, Effect, FileSystem, Option, Order, Predicate } from "effect";
import { yamlDocument } from "@warmbuild/core/documents";
import { exists, readTextIfPresent, realPathIfPresent } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";

// git answers these from local files; one stuck on a stale lock must not stall the daemon.
const GIT_TIMEOUT = "10 seconds";

const git = (dir: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds("git", ["-C", dir, ...args], { timeout: GIT_TIMEOUT });

export interface Repo {
  readonly commonDir: string;
  readonly root: string;
  readonly checkout: string;
}

interface ListedWorktree {
  readonly path: string;
  readonly bare: boolean;
}

export const parseWorktreeList = (output: string): Array<ListedWorktree> => {
  const entries: Array<ListedWorktree> = [];
  for (const line of output.split("\n")) {
    if (line.startsWith("worktree ")) {
      entries.push({ path: line.slice("worktree ".length), bare: false });
    } else if (line === "bare" && entries.length > 0) {
      entries[entries.length - 1] = { ...entries[entries.length - 1]!, bare: true };
    }
  }
  return entries;
};

const rootOf = (commonDir: string) =>
  Effect.gen(function* () {
    const output = yield* git(commonDir, ["worktree", "list", "--porcelain"]);
    const first = parseWorktreeList(output ?? "")[0];
    if (!first || first.bare) return commonDir;
    const real = yield* realPathIfPresent(first.path);
    return real ?? commonDir;
  });

export const repoOf = Effect.fn("repoOf")(function* (dir: string) {
  const output = yield* git(dir, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-common-dir",
  ]);
  const lines = output?.trim().split("\n");
  if (!lines || lines.length < 2) return undefined;
  const checkout = yield* realPathIfPresent(lines[0]!);
  const commonDir = yield* realPathIfPresent(lines[1]!);
  if (!checkout || !commonDir) return undefined;
  const root = yield* rootOf(commonDir);
  const repo: Repo = { checkout, commonDir, root };
  return repo;
});

// repos.json entries written by 1.9.0 hold the shared git directory instead of a checkout.
export const repoRoot = Effect.fn("repoRoot")(function* (entry: string) {
  const output = yield* git(entry, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const commonDir = output?.trim();
  const dir = commonDir ? yield* realPathIfPresent(commonDir) : undefined;
  return dir ? yield* rootOf(dir) : undefined;
});

export const worktreesOf = Effect.fn("worktreesOf")(function* (commonDir: string) {
  const output = yield* git(commonDir, ["worktree", "list", "--porcelain"]);
  if (!output) return [];
  const listed = parseWorktreeList(output).filter((entry) => !entry.bare);
  const real = yield* Effect.forEach(listed, (entry) => realPathIfPresent(entry.path));
  return Arr.dedupe(real.filter((path): path is string => path !== undefined));
});

const SKIP = new Set([
  ".git",
  "node_modules",
  "DerivedData",
  ".build",
  "build",
  "Pods",
  "Carthage",
  ".swiftpm",
  ".worktrees",
  ".claude",
  ".herdr",
]);
const MAX_WALK_DEPTH = 4;
const PROJECT_NAME = /^[A-Za-z0-9_.-]+$/;
const PROJECT_FILES = ["*Package.swift", "*project.yml", "*.xcodeproj/project.pbxproj"];

const packageName = (text: string) => /Package\s*\(\s*name\s*:\s*"([^"]+)"/.exec(text)?.[1];

const xcodegenName = (text: string) => {
  const document = yamlDocument(text);
  if (!Predicate.isObject(document)) return undefined;
  return Predicate.isString(document["name"]) ? document["name"] : undefined;
};

interface FoundProject {
  readonly name: string;
  readonly dir: string;
}

const needsText = (relativePath: string) => {
  const file = basename(relativePath);
  return file === "Package.swift" || file === "project.yml";
};

export const projectIn = (relativePath: string, text: string): FoundProject | undefined => {
  const file = basename(relativePath);
  const dir = dirname(relativePath);
  const found = (name: string | undefined, at: string) =>
    name && PROJECT_NAME.test(name) ? { name, dir: at === "." ? "" : at } : undefined;
  if (file === "Package.swift") return found(packageName(text), dir);
  if (file === "project.yml") return found(xcodegenName(text), dir);
  if (file === "project.pbxproj" && dir.endsWith(".xcodeproj")) {
    return found(basename(dir, ".xcodeproj"), dirname(dir));
  }
  return undefined;
};

const skipped = (relativePath: string) => relativePath.split("/").some((part) => SKIP.has(part));

const trackedProjectFiles = (checkout: string) =>
  Effect.gen(function* () {
    const output = yield* git(checkout, ["ls-files", "-z", "--", ...PROJECT_FILES]);
    return (output ?? "").split("\0").filter((path) => path !== "" && !skipped(path));
  });

const isDirectory = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* Effect.option(fileSystem.stat(path));
    return Option.isSome(info) && info.value.type === "Directory";
  });

const generatedProjectFiles = (
  checkout: string,
  dir: string,
  depth: number,
): Effect.Effect<Array<string>, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem
      .readDirectory(join(checkout, dir))
      .pipe(Effect.orElseSucceed((): Array<string> => []));
    const found = yield* Effect.forEach(
      names.filter((name) => !SKIP.has(name)),
      (name) => projectFilesUnder(checkout, dir ? `${dir}/${name}` : name, depth),
    );
    return found.flat();
  });

const projectFilesUnder = (checkout: string, relativePath: string, depth: number) =>
  Effect.gen(function* () {
    if (relativePath.endsWith(".xcodeproj")) {
      const pbxproj = `${relativePath}/project.pbxproj`;
      const present = yield* exists(join(checkout, pbxproj));
      return present ? [pbxproj] : [];
    }
    const hidden = basename(relativePath).startsWith(".");
    if (depth >= MAX_WALK_DEPTH || hidden) return [];
    const directory = yield* isDirectory(join(checkout, relativePath));
    if (!directory) return [];
    return yield* generatedProjectFiles(checkout, relativePath, depth + 1);
  });

const projectOfFile = (checkout: string, relativePath: string) =>
  Effect.gen(function* () {
    if (!needsText(relativePath)) return projectIn(relativePath, "");
    const text = yield* readTextIfPresent(join(checkout, relativePath));
    return projectIn(relativePath, text ?? "");
  });

const uniquePlaces = (found: ReadonlyArray<FoundProject>) => {
  const byName = Arr.groupBy(found, (project) => project.name);
  const places = Object.entries(byName).map(
    ([name, projects]) => [name, Arr.dedupe(projects.map((project) => project.dir))] as const,
  );
  const unique = places.filter(([, dirs]) => dirs.length === 1);
  const sorted = Arr.sort(
    unique,
    Order.mapInput(Order.String, ([name]: (typeof unique)[number]) => name),
  );
  return new Map(sorted.map(([name, dirs]) => [name, dirs[0]!]));
};

// A name found at two places in one checkout is left out: its targets keep their own paths.
export const projectsOf = Effect.fn("projectsOf")(function* (checkout: string) {
  const tracked = yield* trackedProjectFiles(checkout);
  const generated = yield* generatedProjectFiles(checkout, "", 0);
  const found = yield* Effect.forEach([...tracked, ...generated], (path) =>
    projectOfFile(checkout, path),
  );
  return uniquePlaces(found.filter((project) => project !== undefined));
});

export const upFrom = (relativeDir: string) =>
  relativeDir === ""
    ? ""
    : relativeDir
        .split("/")
        .filter(Boolean)
        .map(() => "/..")
        .join("");

export const isInside = (path: string, dir: string) => {
  const fromDir = relative(dir, path);
  return fromDir === "" || (!fromDir.startsWith("..") && !isAbsolute(fromDir));
};

export const worktreeOf = (path: string, worktrees: ReadonlyArray<string>) => {
  const absolute = resolve(path);
  const containing = worktrees.filter((worktree) => isInside(absolute, worktree));
  const deepestFirst = Arr.sort(
    containing,
    Order.flip(Order.mapInput(Order.Number, (worktree: string) => worktree.length)),
  );
  return deepestFirst[0];
};
