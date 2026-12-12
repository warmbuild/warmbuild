import { Array as Arr, Effect, Path, Schema } from "effect";
import { githubBaseRef, githubEventName, githubSha } from "@warmbuild/core/environment-variables";
import { exists, readTextIfPresent } from "@warmbuild/core/files";
import type { ChildProcessSpawner } from "effect/process";
import { type CommandError, runCommand, runCommandBytes } from "@warmbuild/core/run-command";
import { projectRoots, underRoot, type Tree } from "./select.ts";
import { type SwiftFacts, scanSwift } from "./swift-source.ts";

// What test selection and type-check timing read from git: trees, changed paths and the commit a
// change is compared with.

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  message: Schema.String,
}) {}

interface GitResult<Output> {
  readonly exitCode: number;
  readonly stdout: Output;
  readonly stderr: string;
}

// stdout when git exits 0; otherwise "git <args>: <git's first line of stderr>", the message the
// CLI prints.
type GitRun<Output> = Effect.Effect<
  GitResult<Output>,
  CommandError,
  ChildProcessSpawner.ChildProcessSpawner
>;

const checked =
  (args: ReadonlyArray<string>) =>
  <Output>(run: GitRun<Output>) =>
    run.pipe(
      Effect.mapError(
        (error) => new GitError({ message: `git ${args.join(" ")}: ${error.message}` }),
      ),
      Effect.flatMap((result) => {
        if (result.exitCode === 0) return Effect.succeed(result.stdout);
        const firstLine = result.stderr.trim().split("\n")[0];
        return Effect.fail(new GitError({ message: `git ${args.join(" ")}: ${firstLine}` }));
      }),
    );

const git = (repo: string, args: ReadonlyArray<string>) =>
  runCommand("git", ["-C", repo, ...args], { stderr: "capture" }).pipe(checked(args));

// Output when git succeeds, else null: for probes and fetches whose failure only means "no".
export const gitIfSucceeds = (repo: string, args: ReadonlyArray<string>) =>
  git(repo, args).pipe(Effect.orElseSucceed((): string | null => null));

const lines = (text: string) => text.split("\n").filter(Boolean);
const nulSeparated = (text: string) => text.split("\0").filter(Boolean);

// Directories whose Swift files are never the project's own sources.
const SKIP = /(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|\.swiftpm|node_modules)\//;

export const repoRoot = Effect.fn("repoRoot")(function* (cwd: string) {
  const output = yield* git(cwd, ["rev-parse", "--show-toplevel"]);
  return output.trim();
});

// XcodeGen specs and Xcode project files: what selection reads besides Swift.
const MANIFEST = /(^|\/)project\.yml$|\.xcodeproj\/project\.pbxproj$/;

const isManifest = (path: string) => MANIFEST.test(path) && !SKIP.test(path);

const swiftPaths = (paths: ReadonlyArray<string>) => {
  const roots = projectRoots(paths);
  return paths.filter(
    (path) => path.endsWith(".swift") && !SKIP.test(path) && underRoot(roots, path),
  );
};

// Files read at once from the working tree.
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

// The working tree: tracked files that still exist and untracked files that are not ignored.
export const worktree = Effect.fn("worktree")(function* (repo: string) {
  const listed = yield* git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const paths = Arr.dedupe(yield* existingPaths(repo, nulSeparated(listed)));
  const swiftTexts = yield* readTexts(repo, swiftPaths(paths));
  const manifests = yield* readTexts(repo, paths.filter(isManifest));
  const swift = new Map(swiftTexts.map(([path, text]) => [path, scanSwift(text)] as const));
  const tree: Tree = { paths, swift, manifests: new Map(manifests) };
  return tree;
});

interface BatchEntry {
  readonly path: string;
  // Undefined when the object is missing.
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

// The tree of one commit, read in one `git cat-file --batch`.
export const commitTree = Effect.fn("commitTree")(function* (repo: string, rev: string) {
  const paths = nulSeparated(yield* git(repo, ["ls-tree", "-r", "-z", "--name-only", rev]));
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

export interface Base {
  readonly rev: string;
  readonly how: string;
}

const hasCommit = (repo: string, rev: string) =>
  gitIfSucceeds(repo, ["cat-file", "-e", `${rev}^{commit}`]).pipe(
    Effect.map((output) => output !== null),
  );

const mergeBase = (repo: string, ref: string) =>
  gitIfSucceeds(repo, ["merge-base", ref, "HEAD"]).pipe(
    Effect.map((output) => output?.trim() || null),
  );

// `--base <ref>`: the merge base of that ref and HEAD, or the ref itself in a shallow clone.
const explicitBase = (repo: string, explicit: string) =>
  Effect.gen(function* () {
    if (!(yield* hasCommit(repo, explicit))) {
      yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--depth=1", "origin", explicit]);
    }
    const base = yield* mergeBase(repo, explicit);
    if (base) return { rev: base, how: `merge base with ${explicit}` };
    if (yield* hasCommit(repo, explicit)) return { rev: explicit, how: explicit };
    return null;
  });

const headParents = (repo: string) =>
  Effect.gen(function* () {
    const output = yield* gitIfSucceeds(repo, ["rev-list", "--parents", "-n", "1", "HEAD"]);
    return lines(output ?? "")[0]?.split(" ").slice(1) ?? [];
  });

const firstParentIsHere = (repo: string, parents: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (parents.length < 2) return false;
    return yield* hasCommit(repo, parents[0]!);
  });

// A pull request job checked out at GitHub's merge commit: its first parent is the base branch.
const pullRequestBase = (repo: string) =>
  Effect.gen(function* () {
    let parents = yield* headParents(repo);
    if (!(yield* firstParentIsHere(repo, parents))) {
      // actions/checkout fetches one commit; the merge commit's parents come with one more.
      const sha = (yield* githubSha) ?? "HEAD";
      yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--deepen=1", "origin", sha]);
      parents = yield* headParents(repo);
    }
    if (yield* firstParentIsHere(repo, parents)) {
      return { rev: parents[0]!, how: "the pull request's base branch" };
    }
    const baseRef = yield* githubBaseRef;
    if (!baseRef) return null;
    yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--deepen=50", "origin", baseRef]);
    const base = yield* mergeBase(repo, `origin/${baseRef}`);
    return base ? { rev: base, how: `merge base with origin/${baseRef}` } : null;
  });

// Fallbacks after the remote's own default branch, for remotes without origin/HEAD.
const DEFAULT_BRANCHES = ["origin/main", "origin/master"];

// The merge base with the remote's default branch.
const defaultBranchBase = (repo: string) =>
  Effect.gen(function* () {
    const originHead = ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"];
    const symbolic = yield* gitIfSucceeds(repo, originHead);
    const head = symbolic?.trim().replace(/^refs\/remotes\//, "");
    for (const ref of [head, ...DEFAULT_BRANCHES]) {
      if (!ref) continue;
      const base = yield* mergeBase(repo, ref);
      if (base) return { rev: base, how: `merge base with ${ref}` };
    }
    return null;
  });

const PULL_REQUEST_EVENTS = new Set(["pull_request", "pull_request_target"]);

// What a change is compared with: an explicit ref, a pull request's base branch, or the merge base
// with the remote's default branch.
export const resolveBase = Effect.fn("resolveBase")(function* (
  repo: string,
  explicit: string | null,
) {
  if (explicit) return yield* explicitBase(repo, explicit);
  const event = (yield* githubEventName) ?? "";
  if (PULL_REQUEST_EVENTS.has(event)) return yield* pullRequestBase(repo);
  const base: Base | null = yield* defaultBranchBase(repo);
  return base;
});

// Paths that differ between `base` and HEAD, plus uncommitted and untracked changes when asked.
export const changedPaths = Effect.fn("changedPaths")(function* (
  repo: string,
  base: string,
  withWorktree: boolean,
) {
  const diff = ["diff", "-z", "--name-only", "--no-renames"];
  const committed = nulSeparated(yield* git(repo, [...diff, base, "HEAD"]));
  if (!withWorktree) return committed;
  const uncommitted = nulSeparated(yield* git(repo, [...diff, "HEAD"]));
  const untrackedArgs = ["ls-files", "-z", "--others", "--exclude-standard"];
  const untracked = nulSeparated(yield* git(repo, untrackedArgs));
  return Arr.dedupe([...committed, ...uncommitted, ...untracked]).sort();
});

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const BUILDS_OR_TESTS = /\bxcodebuild\b|\bswift\s+test\b|warmbuild/;

// Workflows that build or test with Xcode or SwiftPM: changing one may change how every test runs.
export const testWorkflows = Effect.fn("testWorkflows")(function* (repo: string, tree: Tree) {
  const workflows = yield* readTexts(repo, tree.paths.filter((path) => WORKFLOW_FILE.test(path)));
  const testing = workflows.filter(([, text]) => BUILDS_OR_TESTS.test(text));
  return new Set(testing.map(([path]) => path));
});

export const headSha = Effect.fn("headSha")(function* (repo: string) {
  const output = yield* git(repo, ["rev-parse", "HEAD"]);
  return output.trim();
});

const GITHUB_REMOTE = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/;

// owner/name of the `origin` remote on GitHub, for asking about the repository from a Mac.
export const githubRepository = Effect.fn("githubRepository")(function* (repo: string) {
  const remote = (yield* gitIfSucceeds(repo, ["remote", "get-url", "origin"]))?.trim() ?? "";
  return GITHUB_REMOTE.exec(remote)?.[1];
});
