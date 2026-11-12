import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SOURCE_ROOT, xcodebuildSettings } from "./Flags.ts";
import { projectsOf, repoOf, repoRoot, worktreesOf } from "./Worktrees.ts";
import { statNames, type StatName, type TagCounters } from "./Stats.ts";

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
  // One socket per worktree (slot), so the server can count each worktree's hits.
  slots: join(home, "s").length < 90 ? join(home, "s") : `/tmp/warmbuild-${process.getuid?.() ?? "user"}-s`,
  // Worktree → slot.
  slotTable: join(home, "slots.json"),
  // Each worktree's last build, from its slot's counters.
  worktreeBuilds: join(home, "worktree-builds.json"),
  store: join(home, "store"),
  cas: join(home, "cas"),
  xcconfig: join(home, "warmbuild.xcconfig"),
  stats: join(home, "stats.json"),
  lastBuild: join(home, "last-build.json"),
  pid: join(home, "warmbuild.pid"),
  log: join(home, "warmbuild.log"),
  mode: join(home, "mode.json"),
  running: join(home, "running.json"),
  // Written by the daemon once its server answers and the xcconfig points at it: what `start` waits on.
  ready: join(home, "ready.json"),
  // The repositories `start` and `link` ran in; every worktree of each is mapped.
  repos: join(home, "repos.json"),
  // The projects of those repositories, as the daemon last wrote them into the xcconfig.
  projects: join(home, "projects.json"),
  // Settings the user edits: { "autoUpdate": false } turns the daily self-update off.
  config: join(home, "config.json"),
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

// The repositories whose worktrees are mapped, each once by its main checkout. Entries naming a
// shared git directory (as 1.9.0 wrote them) or a worktree count as their repository.
export const readRepos = (paths: DevPaths): Array<string> => {
  const repos: Array<string> = [];
  for (const entry of readJson<{ repos?: Array<string> }>(paths.repos)?.repos ?? []) {
    const root = typeof entry === "string" && existsSync(entry) ? repoRoot(entry) : undefined;
    if (root && !repos.includes(root)) repos.push(root);
  }
  return repos;
};

// Adds the repository `dir` belongs to; returns it, or undefined outside a git checkout. Also
// rewrites older entries in the same form.
export const linkRepo = (paths: DevPaths, dir: string) => {
  const repo = repoOf(dir);
  if (!repo) return undefined;
  const repos = readRepos(paths);
  if (!repos.includes(repo.root)) repos.push(repo.root);
  const text = JSON.stringify({ repos }, null, 2);
  let current: string | undefined;
  try {
    current = readFileSync(paths.repos, "utf8");
  } catch {
    current = undefined;
  }
  if (current !== text) writeAtomic(paths.repos, text);
  return repo;
};

export interface Linked {
  // Every worktree of every linked repository.
  readonly worktrees: ReadonlyArray<string>;
  // PROJECT_NAME → directory below the checkout root, for the xcconfig.
  readonly projects: ReadonlyMap<string, string>;
  // Names left out: as many worktrees have them at one place as at another.
  readonly conflicts: ReadonlyArray<string>;
  // Worktrees with a space in the path: Xcode's prefix maps cannot hold them.
  readonly unmappable: ReadonlyArray<string>;
}

// Scanning a checkout's projects reads git and the file tree, so results are kept per worktree and
// read again only after `maxAgeMs`.
export type ProjectScans = Map<string, { readonly at: number; readonly projects: Map<string, string> }>;

export const scanLinked = (paths: DevPaths, scans: ProjectScans = new Map(), now = Date.now(), maxAgeMs = 5 * 60_000): Linked => {
  const worktrees = readRepos(paths).flatMap((r) => worktreesOf(r));
  // How many worktrees have each project at each place. Worktrees on older branches may have a
  // project somewhere else; the place most of them agree on wins (CI builds one of them), and a tie
  // maps neither.
  const places = new Map<string, Map<string, number>>();
  for (const w of worktrees) {
    let scan = scans.get(w);
    if (!scan || now - scan.at > maxAgeMs) {
      scan = { at: now, projects: projectsOf(w) };
      scans.set(w, scan);
    }
    for (const [name, dir] of scan.projects) {
      const counts = places.get(name) ?? new Map<string, number>();
      counts.set(dir, (counts.get(dir) ?? 0) + 1);
      places.set(name, counts);
    }
  }
  for (const w of scans.keys()) if (!worktrees.includes(w)) scans.delete(w);
  const projects = new Map<string, string>();
  const conflicts: Array<string> = [];
  for (const [name, counts] of [...places].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const ranked = [...counts].sort((a, b) => b[1] - a[1]);
    if (ranked.length > 1 && ranked[0]![1] === ranked[1]![1]) conflicts.push(name);
    else projects.set(name, ranked[0]![0]);
  }
  return { worktrees, projects, conflicts, unmappable: worktrees.filter((w) => /\s/.test(w)) };
};

export const readProjects = (paths: DevPaths) => new Map(Object.entries(readJson<Record<string, string>>(paths.projects) ?? {}));

// Read by the projects' Warmbuild build step (Reminder.ts): set on every Mac that has Warmbuild,
// running or stopped, so the step stays silent there.
export const INSTALLED_SETTING = "WARMBUILD_INSTALLED = YES";
const DISABLED = `// Warmbuild is stopped: builds run without the cache. \`warmbuild start\` turns it back on.\n${INSTALLED_SETTING}\n`;

// Worktrees get sockets <slots>/0.sock … <slots>/63.sock; the rest share the main socket and are
// only counted in the total.
export const SLOTS = 64;
export const slotSockets = (dir: string) => new Map(Array.from({ length: SLOTS }, (_, i) => [join(dir, `${i}.sock`), String(i)] as const));

// Xcode's `:identifier` operator: every character other than a letter, digit or underscore becomes
// an underscore, and a leading digit gets one in front.
export const xcodeIdentifier = (s: string) => {
  const id = s.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(id) ? `_${id}` : id;
};

export const readSlots = (paths: DevPaths): Record<string, number> => readJson<Record<string, number>>(paths.slotTable) ?? {};

// Keeps each worktree's slot while it exists, gives new worktrees free ones, and leaves out
// worktrees whose identifiers collide (or have non-ASCII characters, which Xcode may treat
// differently).
export const assignSlots = (paths: DevPaths, worktrees: ReadonlyArray<string>) => {
  const old = readSlots(paths);
  const ids = new Map<string, Array<string>>();
  for (const w of worktrees) {
    const id = xcodeIdentifier(w);
    ids.set(id, [...(ids.get(id) ?? []), w]);
  }
  const usable = worktrees.filter((w) => /^[\x20-\x7e]+$/.test(w) && !/\s/.test(w) && ids.get(xcodeIdentifier(w))!.length === 1);
  const table: Record<string, number> = {};
  const taken = new Set<number>();
  for (const w of usable) {
    const n = old[w];
    if (n !== undefined && n >= 0 && n < SLOTS && !taken.has(n)) {
      table[w] = n;
      taken.add(n);
    }
  }
  let next = 0;
  for (const w of usable) {
    if (table[w] !== undefined) continue;
    while (taken.has(next)) next++;
    if (next >= SLOTS) break;
    table[w] = next;
    taken.add(next);
  }
  if (JSON.stringify(table) !== JSON.stringify(old)) writeAtomic(paths.slotTable, JSON.stringify(table, null, 2));
  return table;
};

export const CAS_PATH = "$(WARMBUILD_DERIVED_DATA)/CompilationCache.noindex";

export const xcconfigText = (paths: DevPaths, projects: ReadonlyMap<string, string>, slots: Readonly<Record<string, number>> = {}) => {
  const sockets = Object.entries(slots).map(([w, n]) => `WARMBUILD_SOCKET_${xcodeIdentifier(w)}=${join(paths.slots, `${n}.sock`)}`);
  const settings = xcodebuildSettings({
    socket: sockets.length ? `$(WARMBUILD_SOCKET_$(WARMBUILD_CHECKOUT:identifier):default=${paths.socket})` : paths.socket,
    // Each DerivedData folder keeps its own on-disk cache, where Xcode keeps it without Warmbuild.
    // One shared folder would answer a worktree's lookups with what another worktree fetched, out of
    // the server's sight, and `status` could not count them; the server's store is shared instead.
    casPath: CAS_PATH,
    workspace: SOURCE_ROOT,
    projects,
  }).flatMap((s) => (s.startsWith("COMPILATION_CACHE_REMOTE_SERVICE_PATH=") ? [...sockets, s] : [s]));
  return [
    "// Written by warmbuild; `warmbuild stop` empties it. Same settings as the GitHub Action, except",
    "// that each build maps its own checkout (found from SRCROOT) to /tmp/warmbuild/src.",
    ...settings.map((s) => {
      const at = s.indexOf("=");
      return `${s.slice(0, at)} = ${s.slice(at + 1)}`;
    }),
    INSTALLED_SETTING,
    "",
  ].join("\n");
};

// Returns true when the file changed.
export const writeXcconfig = (
  paths: DevPaths,
  enabled: boolean,
  projects: ReadonlyMap<string, string> = new Map(),
  slots: Readonly<Record<string, number>> = {},
) => {
  if (enabled) writeAtomic(paths.projects, JSON.stringify(Object.fromEntries(projects), null, 2));
  const text = enabled ? xcconfigText(paths, projects, slots) : DISABLED;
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

// An absolute node path that survives upgrades: Homebrew's versioned Cellar path disappears with
// the next `brew upgrade node`, its opt link does not.
export const stableNode = (node: string) => {
  const real = realpathSync(node);
  const m = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/.exec(real);
  if (m) {
    const opt = `${m[1]}/opt/${m[2]}/bin/node`;
    try {
      if (realpathSync(opt) === real) return opt;
    } catch {
      // No opt link: keep the real path.
    }
  }
  return real;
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
  const nodePath = stableNode(node);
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
export const readStats = (paths: DevPaths) => readJson<Counters & { tags?: Record<string, TagCounters> }>(paths.stats);

// Each worktree's last build, from its slot's running totals: a slot whose counts have not moved for
// IDLE_MS starts a new build when they move again.
export interface WorktreeBuild {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly hits: number;
  readonly misses: number;
}
export interface SlotTracker {
  // Per slot: the totals when its current build began, the last totals, and when they last moved.
  slots: Map<string, { base: TagCounters; last: TagCounters; changedAt: number; build?: WorktreeBuild }>;
}

// Returns the slots whose current build changed.
export const trackSlots = (t: SlotTracker, tags: Record<string, TagCounters>, now: number): Array<string> => {
  const changed: Array<string> = [];
  for (const [tag, totals] of Object.entries(tags)) {
    const s = t.slots.get(tag);
    if (!s) {
      // Counts from before the daemon saw this slot (a restart of the server resets them to zero,
      // so a first sight right after a start is a build that just began).
      t.slots.set(tag, { base: { hits: 0, misses: 0 }, last: totals, changedAt: now, build: { startedAt: now, endedAt: now, hits: totals.hits, misses: totals.misses } });
      changed.push(tag);
      continue;
    }
    if (s.last.hits === totals.hits && s.last.misses === totals.misses) continue;
    const restarted = totals.hits < s.last.hits || totals.misses < s.last.misses;
    if (restarted || now - s.changedAt > IDLE_MS || !s.build) {
      s.base = restarted ? { hits: 0, misses: 0 } : s.last;
      s.build = { startedAt: now, endedAt: now, hits: 0, misses: 0 };
    }
    s.last = totals;
    s.changedAt = now;
    s.build = { ...s.build, endedAt: now, hits: totals.hits - s.base.hits, misses: totals.misses - s.base.misses };
    changed.push(tag);
  }
  return changed;
};

export const readWorktreeBuilds = (paths: DevPaths) => readJson<Record<string, WorktreeBuild>>(paths.worktreeBuilds) ?? {};
export const writeWorktreeBuilds = (paths: DevPaths, builds: Record<string, WorktreeBuild>) => writeAtomic(paths.worktreeBuilds, JSON.stringify(builds));

export const readMode = (paths: DevPaths) => readJson<{ write: boolean }>(paths.mode) ?? { write: false };
export const writeMode = (paths: DevPaths, write: boolean) => writeAtomic(paths.mode, JSON.stringify({ write }));

// The daemon's ready signal: its pid and bundle, so `start` does not take an older daemon's (or a
// stale file) for the one it just started.
export interface Ready {
  readonly pid: number;
  readonly bundle: string;
}
export const writeReady = (paths: DevPaths, ready: Ready) => writeAtomic(paths.ready, JSON.stringify(ready));
export const readReady = (paths: DevPaths) => readJson<Ready>(paths.ready);

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists, under another user.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

// True while `pid` is the daemon the pid file names: a daemon that a newer one replaced must not
// empty the xcconfig or remove the pid file on its way out.
export const ownsPidFile = (paths: DevPaths, pid = process.pid) => {
  try {
    return Number(readFileSync(paths.pid, "utf8")) === pid;
  } catch {
    return false;
  }
};

// Whether the installed bundle's daemon is up: the ready signal names a live process running this
// bundle, which is the one in the pid file.
export const daemonReady = (paths: DevPaths, bundle = bundleHash(paths)) => {
  const ready = readReady(paths);
  return ready !== undefined && ready.bundle === bundle && alive(ready.pid) && ownsPidFile(paths, ready.pid) && xcconfigEnabled(paths);
};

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

// ~/.warmbuild/config.json, edited by hand or by `start` (repositories that declined the include).
export interface DevConfig {
  readonly autoUpdate?: boolean;
  readonly noInclude?: ReadonlyArray<string>;
}
export const readConfig = (paths: DevPaths): DevConfig => readJson<DevConfig>(paths.config) ?? {};
export const updateConfig = (paths: DevPaths, change: (c: DevConfig) => DevConfig) =>
  writeAtomic(paths.config, `${JSON.stringify(change(readConfig(paths)), null, 2)}\n`);

// The xcodebuilds the daemon saw, newest last: where each built, with which DerivedData, whether
// XCODE_XCCONFIG_FILE was set, and whether its worktree asked the cache anything while it ran.
// `warmbuild doctor` and `status` read it to explain a low hit rate.
export interface SeenBuild {
  readonly pid: number;
  readonly worktree?: string | undefined;
  readonly project?: string | undefined;
  readonly derivedData?: string | undefined;
  readonly xcconfigEnv?: boolean | undefined;
  readonly startedAt: number;
  readonly endedAt?: number;
  // undefined: the worktree has no socket of its own, so it cannot be told.
  readonly asked?: boolean | undefined;
}
export const seenBuildsPath = (paths: DevPaths) => join(paths.home, "builds-seen.json");
export const readSeenBuilds = (paths: DevPaths): Array<SeenBuild> => readJson<Array<SeenBuild>>(seenBuildsPath(paths)) ?? [];

