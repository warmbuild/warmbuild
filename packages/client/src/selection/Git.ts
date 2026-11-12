import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoots, underRoot, type Tree } from "./Select.ts";
import { scanSwift } from "./SwiftSource.ts";

export class GitError extends Error {}

const git = (repo: string, args: ReadonlyArray<string>, input?: string): string => {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, input });
  if (r.status !== 0) throw new GitError(`git ${args.join(" ")}: ${(r.stderr ?? "").trim().split("\n")[0]}`);
  return r.stdout;
};

const tryGit = (repo: string, args: ReadonlyArray<string>): string | null => {
  try {
    return git(repo, args);
  } catch {
    return null;
  }
};

const lines = (s: string) => s.split("\n").filter(Boolean);
const nul = (s: string) => s.split("\0").filter(Boolean);

// Directories whose Swift files are never the project's own sources.
const SKIP = /(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|\.swiftpm|node_modules)\//;

export const repoRoot = (cwd: string): string => git(cwd, ["rev-parse", "--show-toplevel"]).trim();

const isManifest = (p: string) => /(^|\/)project\.yml$/.test(p) && !SKIP.test(p);

const swiftPaths = (paths: ReadonlyArray<string>) => {
  const roots = projectRoots(paths);
  return paths.filter((p) => p.endsWith(".swift") && !SKIP.test(p) && underRoot(roots, p));
};

// The working tree: tracked files that still exist and untracked files that are not ignored.
export const worktree = (repo: string): Tree => {
  const paths = nul(git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])).filter((p) => existsSync(join(repo, p)));
  const unique = [...new Set(paths)];
  const swift = new Map(swiftPaths(unique).map((p) => [p, scanSwift(readFileSync(join(repo, p), "utf8"))] as const));
  const manifests = new Map(unique.filter(isManifest).map((p) => [p, readFileSync(join(repo, p), "utf8")] as const));
  return { paths: unique, swift, manifests };
};

// The tree of one commit, read in one `git cat-file --batch`.
export const commitTree = (repo: string, rev: string): Tree => {
  const paths = nul(git(repo, ["ls-tree", "-r", "-z", "--name-only", rev]));
  const wanted = [...swiftPaths(paths), ...paths.filter(isManifest)];
  const swift = new Map<string, ReturnType<typeof scanSwift>>();
  const manifests = new Map<string, string>();
  if (wanted.length > 0) {
    const out = execFileSync("git", ["-C", repo, "cat-file", "--batch"], {
      input: wanted.map((p) => `${rev}:${p}`).join("\n") + "\n",
      maxBuffer: 1024 * 1024 * 1024,
    });
    let at = 0;
    for (const p of wanted) {
      const nl = out.indexOf(10, at);
      const header = out.toString("utf8", at, nl).split(" ");
      if (header[1] === "missing") {
        at = nl + 1;
        continue;
      }
      const size = Number(header[2]);
      const text = out.toString("utf8", nl + 1, nl + 1 + size);
      if (isManifest(p)) manifests.set(p, text);
      else swift.set(p, scanSwift(text));
      at = nl + 1 + size + 1;
    }
  }
  return { paths, swift, manifests };
};

export interface Base {
  readonly rev: string;
  readonly how: string;
}

const hasCommit = (repo: string, rev: string) => tryGit(repo, ["cat-file", "-e", `${rev}^{commit}`]) !== null;

// What a change is compared with.
// - `--base <ref>`: the merge base of that ref and HEAD (or the ref itself in a shallow clone).
// - A pull request job checked out at GitHub's merge commit: its first parent, the base branch.
// - Otherwise the merge base with the remote's default branch.
export const resolveBase = (repo: string, explicit: string | null, env: NodeJS.ProcessEnv): Base | null => {
  if (explicit) {
    if (!hasCommit(repo, explicit)) tryGit(repo, ["fetch", "--no-tags", "--depth=1", "origin", explicit]);
    const mb = tryGit(repo, ["merge-base", explicit, "HEAD"])?.trim();
    if (mb) return { rev: mb, how: `merge base with ${explicit}` };
    return hasCommit(repo, explicit) ? { rev: explicit, how: explicit } : null;
  }
  if (env.GITHUB_EVENT_NAME === "pull_request" || env.GITHUB_EVENT_NAME === "pull_request_target") {
    const parents = () => lines(tryGit(repo, ["rev-list", "--parents", "-n", "1", "HEAD"]) ?? "")[0]?.split(" ").slice(1) ?? [];
    let ps = parents();
    if (ps.length < 2 || !hasCommit(repo, ps[0]!)) {
      // actions/checkout fetches one commit; the merge commit's parents come with one more.
      tryGit(repo, ["fetch", "--no-tags", "--deepen=1", "origin", env.GITHUB_SHA ?? "HEAD"]);
      ps = parents();
    }
    if (ps.length >= 2 && hasCommit(repo, ps[0]!)) return { rev: ps[0]!, how: "the pull request's base branch" };
    const baseRef = env.GITHUB_BASE_REF;
    if (baseRef) {
      tryGit(repo, ["fetch", "--no-tags", "--deepen=50", "origin", baseRef]);
      const mb = tryGit(repo, ["merge-base", `origin/${baseRef}`, "HEAD"])?.trim();
      if (mb) return { rev: mb, how: `merge base with origin/${baseRef}` };
    }
    return null;
  }
  const head = tryGit(repo, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])?.trim().replace(/^refs\/remotes\//, "");
  for (const ref of [head, "origin/main", "origin/master"]) {
    if (!ref) continue;
    const mb = tryGit(repo, ["merge-base", ref, "HEAD"])?.trim();
    if (mb) return { rev: mb, how: `merge base with ${ref}` };
  }
  return null;
};

// Paths that differ between `base` and HEAD, plus uncommitted and untracked changes when asked.
export const changedPaths = (repo: string, base: string, withWorktree: boolean): Array<string> => {
  const committed = nul(git(repo, ["diff", "-z", "--name-only", "--no-renames", base, "HEAD"]));
  if (!withWorktree) return committed;
  const uncommitted = nul(git(repo, ["diff", "-z", "--name-only", "--no-renames", "HEAD"]));
  const untracked = nul(git(repo, ["ls-files", "-z", "--others", "--exclude-standard"]));
  return [...new Set([...committed, ...uncommitted, ...untracked])].sort();
};

// Workflows that build or test with Xcode or SwiftPM: changing one may change how every test runs.
export const testWorkflows = (repo: string, tree: Tree): Set<string> =>
  new Set(
    tree.paths
      .filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p))
      .filter((p) => {
        try {
          return /\bxcodebuild\b|\bswift\s+test\b|warmbuild/.test(readFileSync(join(repo, p), "utf8"));
        } catch {
          return false;
        }
      }),
  );

export const headSha = (repo: string): string => git(repo, ["rev-parse", "HEAD"]).trim();

// owner/name of the `origin` remote on GitHub, for asking about the repository from a Mac.
export const githubRepository = (repo: string): string | undefined => {
  const remote = tryGit(repo, ["remote", "get-url", "origin"])?.trim() ?? "";
  return /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(remote)?.[1];
};
