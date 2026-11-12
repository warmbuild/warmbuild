import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";

// The repositories `warmbuild start` and `link` were run in, and every worktree of each. A build in
// any of them is mapped to /tmp/warmbuild/src by its own project's position in the checkout, so all
// worktrees share CI's keys at once.

const git = (dir: string, args: ReadonlyArray<string>) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
};

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
};

export interface Repo {
  // The repository's shared git directory (the main checkout's .git); the same for all its worktrees.
  readonly commonDir: string;
  // How repos.json names the repository: its main checkout (the shared git directory only for a bare
  // repository), the same from every worktree.
  readonly root: string;
  // The worktree a command ran in.
  readonly checkout: string;
}

// The main checkout of the repository with this shared git directory: the first entry of
// `git worktree list`, unless the repository is bare.
const rootOf = (commonDir: string) => {
  const out = git(commonDir, ["worktree", "list", "--porcelain"]);
  const [first = "", second = ""] = (out ?? "").split("\n");
  if (!first.startsWith("worktree ") || second === "bare") return commonDir;
  return real(first.slice("worktree ".length)) ?? commonDir;
};

export const repoOf = (dir: string): Repo | undefined => {
  const out = git(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"])?.trim().split("\n");
  if (!out || out.length < 2) return undefined;
  const checkout = real(out[0]!);
  const commonDir = real(out[1]!);
  return checkout && commonDir ? { checkout, commonDir, root: rootOf(commonDir) } : undefined;
};

// The repository a repos.json entry names, as `Repo.root`: a checkout, any worktree, or the shared
// git directory (which 1.9.0 recorded) all give the same answer. Undefined once it is gone.
export const repoRoot = (entry: string): string | undefined => {
  const commonDir = git(entry, ["rev-parse", "--path-format=absolute", "--git-common-dir"])?.trim();
  const dir = commonDir ? real(commonDir) : undefined;
  return dir ? rootOf(dir) : undefined;
};

// Every worktree of a repository that still exists, the main checkout first. Bare repositories have
// none of their own.
export const worktreesOf = (commonDir: string): Array<string> => {
  const out = git(commonDir, ["worktree", "list", "--porcelain"]);
  if (!out) return [];
  const list: Array<string> = [];
  let path: string | undefined;
  let bare = false;
  const flush = () => {
    const p = path && !bare ? real(path) : undefined;
    if (p && !list.includes(p)) list.push(p);
    path = undefined;
    bare = false;
  };
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      flush();
      path = line.slice("worktree ".length);
    } else if (line === "bare") bare = true;
  }
  flush();
  return list;
};

// The directories below these never hold the repository's own projects.
const SKIP = new Set([".git", "node_modules", "DerivedData", ".build", "build", "Pods", "Carthage", ".swiftpm", ".worktrees", ".claude", ".herdr"]);

const packageName = (text: string) => /Package\s*\(\s*name\s*:\s*"([^"]+)"/.exec(text)?.[1];

const xcodegenName = (text: string) => {
  try {
    const doc = parseYaml(text) as { name?: unknown } | null;
    return typeof doc?.name === "string" ? doc.name : undefined;
  } catch {
    return undefined;
  }
};

// Xcode's PROJECT_NAME of each project and Swift package in a checkout, with its directory relative
// to the checkout root. That is SRCROOT for each of its targets: `.xcodeproj` files (also those
// XcodeGen writes from a project.yml and git ignores) and local Swift packages. A name found at two
// places in one checkout is left out: its targets keep their own paths.
export const projectsOf = (checkout: string): Map<string, string> => {
  const found = new Map<string, Set<string>>();
  const add = (name: string | undefined, dir: string) => {
    if (!name || !/^[A-Za-z0-9_.-]+$/.test(name)) return;
    const set = found.get(name) ?? new Set<string>();
    set.add(dir === "." ? "" : dir);
    found.set(name, set);
  };
  const consider = (rel: string, text: () => string | undefined) => {
    const file = basename(rel);
    const dir = dirname(rel);
    if (file === "Package.swift") add(packageName(text() ?? ""), dir);
    else if (file === "project.yml") add(xcodegenName(text() ?? ""), dir);
    else if (file === "project.pbxproj" && dir.endsWith(".xcodeproj")) add(basename(dir, ".xcodeproj"), dirname(dir));
  };
  const read = (rel: string) => {
    try {
      return readFileSync(join(checkout, rel), "utf8");
    } catch {
      return undefined;
    }
  };
  const tracked = git(checkout, ["ls-files", "-z", "--", "*Package.swift", "*project.yml", "*.xcodeproj/project.pbxproj"]);
  for (const rel of (tracked ?? "").split("\0").filter(Boolean)) {
    if (rel.split("/").some((part) => SKIP.has(part))) continue;
    consider(rel, () => read(rel));
  }
  // Generated projects that git ignores, a few levels down.
  const walk = (dir: string, depth: number) => {
    let names: Array<string>;
    try {
      names = readdirSync(join(checkout, dir));
    } catch {
      return;
    }
    for (const name of names) {
      if (SKIP.has(name)) continue;
      const rel = dir ? `${dir}/${name}` : name;
      if (name.endsWith(".xcodeproj")) {
        if (existsSync(join(checkout, rel, "project.pbxproj"))) consider(`${rel}/project.pbxproj`, () => "");
        continue;
      }
      if (depth < 4 && !name.startsWith(".")) {
        try {
          if (statSync(join(checkout, rel)).isDirectory()) walk(rel, depth + 1);
        } catch {}
      }
    }
  };
  walk("", 0);
  const out = new Map<string, string>();
  for (const [name, dirs] of found) if (dirs.size === 1) out.set(name, [...dirs][0]!);
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
};

// "../.." for "apps/ios": how far SRCROOT is below the checkout root.
export const upFrom = (relDir: string) =>
  relDir === "" ? "" : relDir.split("/").filter(Boolean).map(() => "/..").join("");

export const isInside = (path: string, dir: string) => {
  const r = relative(dir, path);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

// The worktree a path belongs to, among the linked ones (the deepest, for worktrees nested inside
// another checkout).
export const worktreeOf = (path: string, worktrees: ReadonlyArray<string>) => {
  const p = resolve(path);
  let best: string | undefined;
  for (const w of worktrees) if (isInside(p, w) && (!best || w.length > best.length)) best = w;
  return best;
};
