import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SOURCE_ROOT, xcodebuildSettings } from "./Flags.ts";
import { statNames, type StatName } from "./Stats.ts";

// The cache on a developer's Mac: one long-running server (a LaunchAgent), one xcconfig that every
// Xcode and xcodebuild build reads, and the same prefix maps as CI so keys match what CI filled.

export const devHome = () => process.env.WARMBUILD_HOME ?? join(homedir(), ".warmbuild");

export const devPaths = (home = devHome()) => ({
  home,
  bin: join(home, "bin"),
  bundle: join(home, "bin", "warmbuild.mjs"),
  wrapper: join(home, "bin", "warmbuild"),
  // Unix socket paths are limited to about 100 bytes.
  socket: join(home, "warmbuild.sock").length < 100 ? join(home, "warmbuild.sock") : `/tmp/warmbuild-${process.getuid?.() ?? "user"}.sock`,
  store: join(home, "store"),
  cas: join(home, "cas"),
  xcconfig: join(home, "warmbuild.xcconfig"),
  stats: join(home, "stats.json"),
  lastBuild: join(home, "last-build.json"),
  repos: join(home, "repos.json"),
  pid: join(home, "warmbuild.pid"),
  log: join(home, "warmbuild.log"),
  mode: join(home, "mode.json"),
  running: join(home, "running.json"),
});
export type DevPaths = ReturnType<typeof devPaths>;

export const AGENT_LABEL = "com.warmbuild.cache";
export const agentPlistPath = () => join(homedir(), "Library", "LaunchAgents", `${AGENT_LABEL}.plist`);

const writeAtomic = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
};

const readJson = <A>(path: string): A | undefined => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as A;
  } catch {
    return undefined;
  }
};

const git = (dir: string, args: ReadonlyArray<string>) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 });
  return r.status === 0 ? r.stdout : undefined;
};

// The checkout a directory belongs to: CI maps the repository root (GITHUB_WORKSPACE), so the Mac
// must map the same directory, not wherever the build was started.
export const gitCheckout = (dir: string): string | undefined => {
  const top = git(dir, ["rev-parse", "--show-toplevel"])?.trim();
  try {
    return top ? realpathSync(top) : undefined;
  } catch {
    return undefined;
  }
};

// Every worktree of the repository that `dir` is in (the main checkout included).
export const worktreesOf = (dir: string): Array<string> => {
  const out = git(dir, ["worktree", "list", "--porcelain"]);
  if (!out) return existsSync(dir) ? [realpathSync(dir)] : [];
  return out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length))
    .filter((p) => existsSync(p))
    .map((p) => realpathSync(p));
};

// The repositories a developer used `warmbuild start` or `warmbuild link` in.
export const readRepos = (paths: DevPaths): Array<string> => readJson<{ repos?: Array<string> }>(paths.repos)?.repos ?? [];

export const addRepo = (paths: DevPaths, checkout: string) => {
  const repos = readRepos(paths);
  if (!repos.includes(checkout)) writeAtomic(paths.repos, JSON.stringify({ repos: [...repos, checkout] }, null, 2));
};

// Each registered repository's worktrees, found again on every call, so a new `git worktree add`
// is picked up without asking. Paths with spaces cannot go into the space-separated prefix maps.
export const mappedCheckouts = (paths: DevPaths) => {
  const all = new Set<string>();
  for (const repo of readRepos(paths)) {
    if (!existsSync(repo)) continue;
    for (const w of worktreesOf(repo)) all.add(w);
  }
  const usable = [...all].filter((p) => !/\s/.test(p)).sort();
  const skipped = [...all].filter((p) => /\s/.test(p)).sort();
  return { usable, skipped };
};

const DISABLED = "// Warmbuild is stopped: builds run without the cache. `warmbuild start` turns it back on.\n";

export const xcconfigText = (paths: DevPaths, checkouts: ReadonlyArray<string>) => {
  const [first, ...others] = checkouts;
  const settings = xcodebuildSettings({
    socket: paths.socket,
    casPath: paths.cas,
    workspace: first ?? SOURCE_ROOT,
    sourceRoot: first ? SOURCE_ROOT : undefined,
    otherWorkspaces: others,
  });
  return [
    "// Written by warmbuild; `warmbuild stop` empties it. Same settings as the GitHub Action.",
    ...settings.map((s) => {
      const at = s.indexOf("=");
      return `${s.slice(0, at)} = ${s.slice(at + 1)}`;
    }),
    "",
  ].join("\n");
};

// Returns true when the file changed.
export const writeXcconfig = (paths: DevPaths, enabled: boolean, checkouts: ReadonlyArray<string> = []) => {
  const text = enabled ? xcconfigText(paths, checkouts) : DISABLED;
  let current: string | undefined;
  try {
    current = readFileSync(paths.xcconfig, "utf8");
  } catch {
    current = undefined;
  }
  if (current === text) return false;
  writeAtomic(paths.xcconfig, text);
  return true;
};

export const xcconfigEnabled = (paths: DevPaths) => {
  try {
    return readFileSync(paths.xcconfig, "utf8").includes("COMPILATION_CACHE_REMOTE_SERVICE_PATH");
  } catch {
    return false;
  }
};

// Copies the running bundle to ~/.warmbuild/bin (install.sh puts it there already) and writes a
// `warmbuild` wrapper with an absolute node path, so the LaunchAgent and Xcode scheme actions do not
// depend on a shell's PATH.
export const install = (paths: DevPaths, bundle = process.argv[1]!, node = process.execPath) => {
  const source = realpathSync(bundle);
  mkdirSync(paths.bin, { recursive: true });
  if (source !== resolve(paths.bundle) && (!existsSync(paths.bundle) || source !== realpathSync(paths.bundle))) {
    const temp = `${paths.bundle}.${process.pid}.tmp`;
    cpSync(source, temp);
    renameSync(temp, paths.bundle);
  }
  const nodePath = realpathSync(node);
  writeFileSync(paths.wrapper, `#!/bin/sh\nexec "${nodePath}" "${paths.bundle}" "$@"\n`);
  chmodSync(paths.wrapper, 0o755);
  return { node: nodePath };
};

// The installed bundle's hash. The daemon records the one it runs, so `start` after an update
// (install.sh or a new copy) restarts it on the new version.
export const bundleHash = (paths: DevPaths) => {
  try {
    return createHash("sha256").update(readFileSync(paths.bundle)).digest("hex");
  } catch {
    return "";
  }
};
export const readRunningHash = (paths: DevPaths) => readJson<{ bundle?: string }>(paths.running)?.bundle ?? "";
export const writeRunningHash = (paths: DevPaths, hash: string) => writeAtomic(paths.running, JSON.stringify({ bundle: hash }));

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const launchAgentPlist = (paths: DevPaths, node: string, write: boolean) => {
  const args = [node, paths.bundle, "daemon", ...(write ? ["--write"] : [])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(paths.log)}</string>
  <key>StandardErrorPath</key><string>${xml(paths.log)}</string>
</dict>
</plist>
`;
};

export const launchctl = (args: ReadonlyArray<string>) =>
  spawnSync("/bin/launchctl", args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 30_000 });

export const guiDomain = () => `gui/${process.getuid?.() ?? 501}`;

// Counters of the last build. The server runs for days, so a build is a burst of cache traffic:
// activity after IDLE_MS of quiet starts a new one.
export const IDLE_MS = 20_000;

type Counters = Record<StatName, number>;
export interface LastBuild {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly counters: Counters;
}
export interface Tracker {
  previous?: Counters;
  base?: Counters;
  changedAt: number;
  last?: LastBuild;
}

const zero = (): Counters => Object.fromEntries(statNames.map((n) => [n, 0])) as Counters;
const same = (a: Counters, b: Counters) => statNames.every((n) => a[n] === b[n]);

// Feeds one snapshot of the server's cumulative counters; returns true when the last build changed.
export const track = (t: Tracker, snapshot: Counters, now: number): boolean => {
  const previous = t.previous;
  t.previous = snapshot;
  if (!previous) {
    // The first snapshot after the daemon started: nothing to compare with yet.
    t.changedAt = now;
    return false;
  }
  if (same(previous, snapshot)) return false;
  // The server restarted and its counters began again.
  const restarted = statNames.some((n) => snapshot[n] < previous[n]);
  if (restarted || !t.base || !t.last || now - t.changedAt > IDLE_MS) {
    t.base = restarted ? zero() : previous;
    t.last = { startedAt: now, endedAt: now, counters: zero() };
  }
  t.changedAt = now;
  const base = t.base;
  t.last = { ...t.last, endedAt: now, counters: Object.fromEntries(statNames.map((n) => [n, snapshot[n] - base[n]])) as Counters };
  return true;
};

export const summarize = (c: Counters) => {
  const hits = c.kvLocalHits + c.kvRemoteHits + c.kvBundleHits;
  const lookups = hits + c.kvMisses;
  return {
    hits,
    misses: c.kvMisses,
    hitRate: lookups === 0 ? 0 : hits / lookups,
    remoteHits: c.kvRemoteHits + c.kvBundleHits,
    localHits: c.kvLocalHits,
    mbDown: c.bytesDown / 1e6,
    mbUp: c.bytesUp / 1e6,
    httpFailures: c.httpFailures,
  };
};

export const readLastBuild = (paths: DevPaths) => readJson<LastBuild>(paths.lastBuild);
export const writeLastBuild = (paths: DevPaths, last: LastBuild) => writeAtomic(paths.lastBuild, JSON.stringify(last));
export const readStats = (paths: DevPaths) => readJson<Counters>(paths.stats);

export const readMode = (paths: DevPaths) => readJson<{ write: boolean }>(paths.mode) ?? { write: false };
export const writeMode = (paths: DevPaths, write: boolean) => writeAtomic(paths.mode, JSON.stringify({ write }));

export const runningPid = (paths: DevPaths) => {
  try {
    const pid = Number(readFileSync(paths.pid, "utf8"));
    if (!Number.isInteger(pid) || pid <= 0) return undefined;
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
};
