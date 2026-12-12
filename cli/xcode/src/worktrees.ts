import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Array as Arr, Effect, FileSystem, Order } from "effect";
import { parse as parseYaml } from "yaml";
import { exists, readTextIfPresent, realPathIfPresent } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/run-command";

// The repositories `warmbuild start` and `link` were run in, and every worktree of each. A build in
// any of them is mapped to /tmp/warmbuild/src by its own project's position in the checkout, so all
// worktrees share CI's keys at once.

// git answers these from local files; one stuck on a stale lock must not stall the daemon.
const GIT_TIMEOUT = "10 seconds";

const git = (dir: string, args: ReadonlyArray<string>) =>
  outputIfSucceeds("git", ["-C", dir, ...args], { timeout: GIT_TIMEOUT });

export interface Repo {
  // The repository's shared git directory (the main checkout's .git); the same for all its
  // worktrees.
  readonly commonDir: string;
  // How repos.json names the repository: its main checkout (the shared git directory only for a
  // bare repository), the same from every worktree.
  readonly root: string;
  // The worktree a command ran in.
  readonly checkout: string;
}

interface ListedWorktree {
  readonly path: string;
  readonly bare: boolean;
}

// `git worktree list --porcelain`: a "worktree <path>" line opens each entry, "bare" marks one.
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

// The main checkout of the repository with this shared git directory: the first entry of
// `git worktree list`, unless the repository is bare.
const rootOf = (commonDir: string) =>
  Effect.gen(function* () {
    const output = yield* git(commonDir, ["worktree", "list", "--porcelain"]);
    const first = parseWorktreeList(output ?? "")[0];
    if (!first || first.bare) return commonDir;
    return (yield* realPathIfPresent(first.path)) ?? commonDir;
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
  const repo: Repo = { checkout, commonDir, root: yield* rootOf(commonDir) };
  return repo;
});

// The repository a repos.json entry names, as `Repo.root`: a checkout, any worktree, or the shared
// git directory (which 1.9.0 recorded) all give the same answer. Undefined once it is gone.
export const repoRoot = Effect.fn("repoRoot")(function* (entry: string) {
  const output = yield* git(entry, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const commonDir = output?.trim();
  const dir = commonDir ? yield* realPathIfPresent(commonDir) : undefined;
  return dir ? yield* rootOf(dir) : undefined;
});

// Every worktree of a repository that still exists, the main checkout first. Bare repositories
// have none of their own.
export const worktreesOf = Effect.fn("worktreesOf")(function* (commonDir: string) {
  const output = yield* git(commonDir, ["worktree", "list", "--porcelain"]);
  if (!output) return [];
  const listed = parseWorktreeList(output).filter((entry) => !entry.bare);
  const real = yield* Effect.forEach(listed, (entry) => realPathIfPresent(entry.path));
  return Arr.dedupe(real.filter((path): path is string => path !== undefined));
});

// The directories below these never hold the repository's own projects.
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
// Generated projects that git ignores sit a few levels down; deeper ones are vendored code.
const MAX_WALK_DEPTH = 4;
const PROJECT_NAME = /^[A-Za-z0-9_.-]+$/;
const PROJECT_FILES = ["*Package.swift", "*project.yml", "*.xcodeproj/project.pbxproj"];

const packageName = (text: string) => /Package\s*\(\s*name\s*:\s*"([^"]+)"/.exec(text)?.[1];

const xcodegenName = (text: string) => {
  try {
    const document = parseYaml(text) as { name?: unknown } | null;
    return typeof document?.name === "string" ? document.name : undefined;
  } catch {
    return undefined;
  }
};

interface FoundProject {
  readonly name: string;
  // Relative to the checkout root; "" for the root itself.
  readonly dir: string;
}

const needsText = (relativePath: string) => {
  const file = basename(relativePath);
  return file === "Package.swift" || file === "project.yml";
};

// The project a file declares: a Swift package, an XcodeGen spec or an Xcode project.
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
    return info._tag === "Some" && info.value.type === "Directory";
  });

// `.xcodeproj` bundles below `dir`, as paths of their project.pbxproj, including those git
// ignores (XcodeGen's output).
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
      return (yield* exists(join(checkout, pbxproj))) ? [pbxproj] : [];
    }
    const hidden = basename(relativePath).startsWith(".");
    if (depth >= MAX_WALK_DEPTH || hidden) return [];
    if (!(yield* isDirectory(join(checkout, relativePath)))) return [];
    return yield* generatedProjectFiles(checkout, relativePath, depth + 1);
  });

const projectOfFile = (checkout: string, relativePath: string) =>
  Effect.gen(function* () {
    const text = needsText(relativePath)
      ? ((yield* readTextIfPresent(join(checkout, relativePath))) ?? "")
      : "";
    return projectIn(relativePath, text);
  });

// Each name found at exactly one place; a name at two places in one checkout is left out.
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

// Xcode's PROJECT_NAME of each project and Swift package in a checkout, with its directory
// relative to the checkout root. That is SRCROOT for each of its targets: `.xcodeproj` files (also
// those XcodeGen writes from a project.yml and git ignores) and local Swift packages. A name found
// at two places in one checkout is left out: its targets keep their own paths.
export const projectsOf = Effect.fn("projectsOf")(function* (checkout: string) {
  const tracked = yield* trackedProjectFiles(checkout);
  const generated = yield* generatedProjectFiles(checkout, "", 0);
  const found = yield* Effect.forEach([...tracked, ...generated], (path) =>
    projectOfFile(checkout, path),
  );
  return uniquePlaces(found.filter((project) => project !== undefined));
});

// "../.." for "apps/ios": how far SRCROOT is below the checkout root.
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

// The worktree a path belongs to, among the linked ones (the deepest, for worktrees nested inside
// another checkout).
export const worktreeOf = (path: string, worktrees: ReadonlyArray<string>) => {
  const absolute = resolve(path);
  const containing = worktrees.filter((worktree) => isInside(absolute, worktree));
  const deepestFirst = Arr.sort(
    containing,
    Order.flip(Order.mapInput(Order.Number, (worktree: string) => worktree.length)),
  );
  return deepestFirst[0];
};
