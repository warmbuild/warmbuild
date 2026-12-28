import { Array as Arr, Effect, Path } from "effect";
import { githubEventName } from "@warmbuild/core/environment-variables";
import { exists, readTextIfPresent } from "@warmbuild/core/files";
import { runCommandBytes } from "@warmbuild/core/process/run-command";
import { type Base, defaultBranchBase, explicitBase, pullRequestBase } from "./base-commit.ts";
import { checked, git, gitIfSucceeds } from "./git-command.ts";
import { projectRoots, underRoot } from "../project/roots.ts";
import { runsTests } from "../project/workflows.ts";
import type { Tree } from "../select.ts";
import { type SwiftFacts, scanSwift } from "../swift-source.ts";

const nulSeparated = (text: string) => text.split("\0").filter(Boolean);

const NOT_PROJECT_SOURCES =
  /(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|\.swiftpm|node_modules)\//;

export const repoRoot = Effect.fn("repoRoot")(function* (cwd: string) {
  const output = yield* git(cwd, ["rev-parse", "--show-toplevel"]);
  return output.trim();
});

const MANIFEST = /(^|\/)(project\.yml|Package\.swift)$|\.xcodeproj\/project\.pbxproj$/;

const isManifest = (path: string) => MANIFEST.test(path) && !NOT_PROJECT_SOURCES.test(path);

const swiftPaths = (paths: ReadonlyArray<string>) => {
  const roots = projectRoots(paths);
  return paths.filter(
    (path) => path.endsWith(".swift") && !NOT_PROJECT_SOURCES.test(path) && underRoot(roots, path),
  );
};

const READ_CONCURRENCY = 16;

const readTexts = (repo: string, paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const pathService = yield* Path.Path;
    const texts = yield* Effect.forEach(
      paths,
      (path) => readTextIfPresent(pathService.join(repo, path)),
      { concurrency: READ_CONCURRENCY },
    );
    return paths.map((path, index) => [path, texts[index] ?? ""] as const);
  });

const existingPaths = (repo: string, paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const pathService = yield* Path.Path;
    const present = yield* Effect.forEach(paths, (path) => exists(pathService.join(repo, path)), {
      concurrency: READ_CONCURRENCY,
    });
    return paths.filter((_, index) => present[index]);
  });

export const worktree = Effect.fn("worktree")(function* (repo: string) {
  const listed = yield* git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const present = yield* existingPaths(repo, nulSeparated(listed));
  const paths = Arr.dedupe(present);
  const swiftTexts = yield* readTexts(repo, swiftPaths(paths));
  const manifests = yield* readTexts(repo, paths.filter(isManifest));
  const swift = new Map(swiftTexts.map(([path, text]) => [path, scanSwift(text)] as const));
  const tree: Tree = { paths, swift, manifests: new Map(manifests) };
  return tree;
});

interface BatchEntry {
  readonly path: string;
  readonly text: string | undefined;
}

const NEWLINE = 10;

// `git cat-file --batch` output: per object a "<oid> <type> <size>" header (or "<name> missing"),
// then <size> bytes and a newline.
export const parseCatFileBatch = (
  output: Uint8Array,
  paths: ReadonlyArray<string>,
): Array<BatchEntry> => {
  const decoder = new TextDecoder();
  const entries: Array<BatchEntry> = [];
  let at = 0;
  for (const path of paths) {
    const headerEnd = output.indexOf(NEWLINE, at);
    const header = decoder.decode(output.subarray(at, headerEnd)).split(" ");
    if (header[1] === "missing") {
      entries.push({ path, text: undefined });
      at = headerEnd + 1;
      continue;
    }
    const size = Number(header[2]);
    const text = decoder.decode(output.subarray(headerEnd + 1, headerEnd + 1 + size));
    entries.push({ path, text });
    at = headerEnd + 1 + size + 1;
  }
  return entries;
};

const readAtCommit = (repo: string, rev: string, paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (paths.length === 0) return [];
    const args = ["cat-file", "--batch"];
    const input = `${paths.map((path) => `${rev}:${path}`).join("\n")}\n`;
    const run = runCommandBytes("git", ["-C", repo, ...args], { input, stderr: "capture" });
    const output = yield* run.pipe(checked(args));
    return parseCatFileBatch(output, paths);
  });

export const commitTree = Effect.fn("commitTree")(function* (repo: string, rev: string) {
  const listed = yield* git(repo, ["ls-tree", "-r", "-z", "--name-only", rev]);
  const paths = nulSeparated(listed);
  const wanted = [...swiftPaths(paths), ...paths.filter(isManifest)];
  const entries = yield* readAtCommit(repo, rev, wanted);
  const swift = new Map<string, SwiftFacts>();
  const manifests = new Map<string, string>();
  for (const entry of entries) {
    if (entry.text === undefined) continue;
    if (isManifest(entry.path)) manifests.set(entry.path, entry.text);
    else swift.set(entry.path, scanSwift(entry.text));
  }
  const tree: Tree = { paths, swift, manifests };
  return tree;
});

const PULL_REQUEST_EVENTS = new Set(["pull_request", "pull_request_target"]);

export const resolveBase = Effect.fn("resolveBase")(function* (
  repo: string,
  explicit: string | null,
) {
  if (explicit) return yield* explicitBase(repo, explicit);
  const event = yield* githubEventName;
  if (PULL_REQUEST_EVENTS.has(event ?? "")) return yield* pullRequestBase(repo);
  const base: Base | null = yield* defaultBranchBase(repo);
  return base;
});

export const changedBetween = Effect.fn("changedBetween")(function* (
  repo: string,
  from: string,
  to: string,
) {
  const output = yield* git(repo, ["diff", "-z", "--name-only", "--no-renames", from, to]);
  return nulSeparated(output);
});

export const changedPaths = Effect.fn("changedPaths")(function* (
  repo: string,
  base: string,
  withWorktree: boolean,
) {
  const diff = ["diff", "-z", "--name-only", "--no-renames"];
  const committedOutput = yield* git(repo, [...diff, base, "HEAD"]);
  const committed = nulSeparated(committedOutput);
  if (!withWorktree) return committed;
  const uncommittedOutput = yield* git(repo, [...diff, "HEAD"]);
  const untrackedArgs = ["ls-files", "-z", "--others", "--exclude-standard"];
  const untrackedOutput = yield* git(repo, untrackedArgs);
  const uncommitted = nulSeparated(uncommittedOutput);
  const untracked = nulSeparated(untrackedOutput);
  return Arr.dedupe([...committed, ...uncommitted, ...untracked]).sort();
});

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;

export const testWorkflows = Effect.fn("testWorkflows")(function* (repo: string, tree: Tree) {
  const workflows = yield* readTexts(
    repo,
    tree.paths.filter((path) => WORKFLOW_FILE.test(path)),
  );
  const testing = workflows.filter(([, text]) => runsTests(text));
  return new Set(testing.map(([path]) => path));
});

export const headSha = Effect.fn("headSha")(function* (repo: string) {
  const output = yield* git(repo, ["rev-parse", "HEAD"]);
  return output.trim();
});

const GITHUB_REMOTE = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/;

export const githubRepository = Effect.fn("githubRepository")(function* (repo: string) {
  const output = yield* gitIfSucceeds(repo, ["remote", "get-url", "origin"]);
  const remote = output?.trim() ?? "";
  return GITHUB_REMOTE.exec(remote)?.[1];
});
