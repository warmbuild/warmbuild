import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Array as Arr, Clock, Effect, FileSystem, Order, Schema } from "effect";
import { home as homeVariable, warmbuildHome } from "@warmbuild/core/environment-variables";
import {
  exists,
  readBytesIfPresent,
  readJsonIfPresent,
  readTextIfPresent,
  realPathIfPresent,
  writeAtomic,
  writeIfChanged,
} from "@warmbuild/core/files";
import { SOURCE_ROOT, xcodebuildSettings } from "@warmbuild/xcode/flags";
import { isAlive } from "@warmbuild/core/process-signals";
import { type ProgramKind, programKind } from "@warmbuild/core/program";
import { outputIfSucceeds, runCommand } from "@warmbuild/core/run-command";
import {
  failedRequests,
  type StatName,
  statNames,
  type TagCounters,
  zeroCounters,
} from "@warmbuild/cas/stats";
import { projectsOf, repoOf, repoRoot, worktreesOf } from "@warmbuild/xcode/worktrees";

// The cache on a developer's Mac: one long-running server (a LaunchAgent), one xcconfig that every
// Xcode and xcodebuild build reads, and the same prefix maps as CI so keys match what CI filled.

export const devHome: Effect.Effect<string> = Effect.map(
  warmbuildHome,
  (home) => home ?? join(homedir(), ".warmbuild"),
);

// Unix socket paths are limited to about 104 bytes; the slot sockets add "/63.sock".
const MAX_SOCKET_PATH = 100;
const MAX_SLOTS_DIR = 90;

const userTag = () => process.getuid?.() ?? "user";

export const devPaths = (home: string, kind: ProgramKind = programKind) => {
  const socket = join(home, "warmbuild.sock");
  const slots = join(home, "s");
  const command = join(home, "bin", "warmbuild");
  const bundle = join(home, "bin", "warmbuild.mjs");
  return {
    home,
    bin: join(home, "bin"),
    kind,
    // The installed program the LaunchAgent runs and self-update replaces: the single binary
    // itself, or the bundle that `command` (a wrapper) runs on node.
    program: kind === "binary" ? command : bundle,
    bundle,
    // What the user calls: the binary, or a wrapper script with an absolute node path.
    command,
    socket: socket.length < MAX_SOCKET_PATH ? socket : `/tmp/warmbuild-${userTag()}.sock`,
    // One socket per worktree (slot), so the server can count each worktree's hits.
    slots: slots.length < MAX_SLOTS_DIR ? slots : `/tmp/warmbuild-${userTag()}-s`,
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
    // Written by the daemon once its server answers and the xcconfig points at it: what `start`
    // waits on.
    ready: join(home, "ready.json"),
    // The repositories `start` and `link` ran in; every worktree of each is mapped.
    repos: join(home, "repos.json"),
    // The projects of those repositories, as the daemon last wrote them into the xcconfig.
    projects: join(home, "projects.json"),
    // The daemon's last scan of those repositories' worktrees: `status` and `doctor` read it
    // while the daemon runs instead of starting git for every worktree again.
    linked: join(home, "linked.json"),
    // Settings the user edits: { "autoUpdate": false } turns the daily self-update off.
    config: join(home, "config.json"),
  };
};
export type DevPaths = ReturnType<typeof devPaths>;

// The paths under WARMBUILD_HOME (default ~/.warmbuild).
export const currentDevPaths: Effect.Effect<DevPaths> = Effect.map(devHome, devPaths);

export const AGENT_LABEL = "com.warmbuild.cache";

export const userHome: Effect.Effect<string> = Effect.map(
  homeVariable,
  (home) => home ?? homedir(),
);

export const launchAgentsDir: Effect.Effect<string> = Effect.map(userHome, (home) =>
  join(home, "Library", "LaunchAgents"),
);

export const agentPlistPath: Effect.Effect<string> = Effect.map(launchAgentsDir, (dir) =>
  join(dir, `${AGENT_LABEL}.plist`),
);

const writeState = (path: string, text: string) => writeAtomic(path, text).pipe(Effect.orDie);

// git answers from local files; a stuck one must not stall `start` or the daemon.
const GIT_TIMEOUT = "10 seconds";

// The checkout a directory belongs to: CI maps the repository root (GITHUB_WORKSPACE), so the Mac
// must map the same directory, not wherever the build was started.
export const gitCheckout = Effect.fn("gitCheckout")(function* (dir: string) {
  const output = yield* outputIfSucceeds("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
    timeout: GIT_TIMEOUT,
  });
  const top = output?.trim();
  return top ? yield* realPathIfPresent(top) : undefined;
});

const ReposFile = Schema.Struct({ repos: Schema.optional(Schema.Array(Schema.Unknown)) });

const rootOfEntry = (entry: unknown) =>
  Effect.gen(function* () {
    if (typeof entry !== "string") return undefined;
    if (!(yield* exists(entry))) return undefined;
    return yield* repoRoot(entry);
  });

// The repositories whose worktrees are mapped, each once by its main checkout. Entries naming a
// shared git directory (as 1.9.0 wrote them) or a worktree count as their repository.
export const readRepos = Effect.fn("readRepos")(function* (paths: DevPaths) {
  const file = yield* readJsonIfPresent(paths.repos, ReposFile);
  const roots = yield* Effect.forEach(file?.repos ?? [], rootOfEntry);
  return Arr.dedupe(roots.filter((root): root is string => root !== undefined));
});

// Adds the repository `dir` belongs to; returns it, or undefined outside a git checkout. Also
// rewrites older entries in the same form.
export const linkRepo = Effect.fn("linkRepo")(function* (paths: DevPaths, dir: string) {
  const repo = yield* repoOf(dir);
  if (!repo) return undefined;
  const known = yield* readRepos(paths);
  const repos = known.includes(repo.root) ? known : [...known, repo.root];
  yield* writeIfChanged(paths.repos, JSON.stringify({ repos }, null, 2)).pipe(Effect.orDie);
  return repo;
});

export interface Linked {
  // The linked repositories (their common git directories' checkouts), as readRepos gives them.
  readonly repositories: ReadonlyArray<string>;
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
export type ProjectScans = Map<
  string,
  { readonly at: number; readonly projects: ReadonlyMap<string, string> }
>;

// Worktrees' projects rarely move; a moved one is picked up within this long.
const PROJECT_SCAN_MAX_AGE_MS = 5 * 60_000;

const scannedProjects = (scans: ProjectScans, worktree: string, now: number, maxAgeMs: number) =>
  Effect.gen(function* () {
    const cached = scans.get(worktree);
    if (cached && now - cached.at <= maxAgeMs) return cached.projects;
    const projects = yield* projectsOf(worktree);
    scans.set(worktree, { at: now, projects });
    return projects;
  });

interface ProjectPlace {
  readonly name: string;
  readonly dir: string;
}

type Placement =
  | { readonly kind: "mapped"; readonly name: string; readonly dir: string }
  | { readonly kind: "conflict"; readonly name: string };

const byCountDescending = Order.flip(
  Order.mapInput(Order.Number, (entry: readonly [string, number]) => entry[1]),
);

// Worktrees on older branches may have a project somewhere else; the place most of them agree on
// wins (CI builds one of them), and a tie maps neither.
const placementOf = (name: string, places: ReadonlyArray<ProjectPlace>): Placement => {
  const counts = Arr.groupBy(places, (place) => place.dir);
  const ranked = Arr.sort(
    Object.entries(counts).map(([dir, same]) => [dir, same.length] as const),
    byCountDescending,
  );
  const [first, second] = ranked;
  if (second && first![1] === second[1]) return { kind: "conflict", name };
  return { kind: "mapped", name, dir: first![0] };
};

// How the linked worktrees' projects map, by majority per name, sorted by name.
export const placeProjects = (places: ReadonlyArray<ProjectPlace>) => {
  const byName = Arr.groupBy(places, (place) => place.name);
  const names = Arr.sort(Object.keys(byName), Order.String);
  const placements = names.map((name) => placementOf(name, byName[name]!));
  const projects = new Map<string, string>();
  for (const placement of placements) {
    if (placement.kind === "mapped") projects.set(placement.name, placement.dir);
  }
  const conflicts = placements.filter((placement) => placement.kind === "conflict");
  return { projects, conflicts: conflicts.map((placement) => placement.name) };
};

const forgetGoneWorktrees = (scans: ProjectScans, worktrees: ReadonlyArray<string>) => {
  for (const worktree of [...scans.keys()]) {
    if (!worktrees.includes(worktree)) scans.delete(worktree);
  }
};

const LinkedFile = Schema.Struct({
  repositories: Schema.Array(Schema.String),
  worktrees: Schema.Array(Schema.String),
  projects: Schema.Record(Schema.String, Schema.String),
  conflicts: Schema.Array(Schema.String),
  unmappable: Schema.Array(Schema.String),
});

export const writeLinked = (paths: DevPaths, linked: Linked) => {
  const file = { ...linked, projects: Object.fromEntries(linked.projects) };
  return writeState(paths.linked, JSON.stringify(file));
};

const readLinked = Effect.fn("readLinked")(function* (paths: DevPaths) {
  const file = yield* readJsonIfPresent(paths.linked, LinkedFile);
  if (file === undefined) return undefined;
  const linked: Linked = { ...file, projects: new Map(Object.entries(file.projects)) };
  return linked;
});

// The linked worktrees: the running daemon's last scan (at most a few seconds old), else a scan
// now. A scan starts git once per repository and once per worktree, which takes minutes on a busy
// Mac with many worktrees.
export const linkedWorktrees = Effect.fn("linkedWorktrees")(function* (
  paths: DevPaths,
  daemonRuns: boolean,
) {
  const saved = daemonRuns ? yield* readLinked(paths) : undefined;
  if (saved !== undefined) return saved;
  return yield* scanLinked(paths);
});

export const scanLinked = Effect.fn("scanLinked")(function* (
  paths: DevPaths,
  scans: ProjectScans = new Map(),
  maxAgeMs: number = PROJECT_SCAN_MAX_AGE_MS,
) {
  const now = yield* Clock.currentTimeMillis;
  const repos = yield* readRepos(paths);
  const worktrees = (yield* Effect.forEach(repos, worktreesOf)).flat();
  const places = yield* Effect.forEach(worktrees, (worktree) =>
    Effect.map(scannedProjects(scans, worktree, now, maxAgeMs), (projects) =>
      [...projects].map(([name, dir]) => ({ name, dir })),
    ),
  );
  forgetGoneWorktrees(scans, worktrees);
  const { projects, conflicts } = placeProjects(places.flat());
  const linked: Linked = {
    repositories: repos,
    worktrees,
    projects,
    conflicts,
    unmappable: worktrees.filter((worktree) => /\s/.test(worktree)),
  };
  return linked;
});

const ProjectsFile = Schema.Record(Schema.String, Schema.String);

export const readProjects = Effect.fn("readProjects")(function* (paths: DevPaths) {
  const projects = yield* readJsonIfPresent(paths.projects, ProjectsFile);
  return new Map(Object.entries(projects ?? {}));
});

// Read by the projects' Warmbuild build step (Reminder.ts): set on every Mac that has Warmbuild,
// running or stopped, so the step stays silent there.
export const INSTALLED_SETTING = "WARMBUILD_INSTALLED = YES";
const DISABLED =
  "// Warmbuild is stopped: builds run without the cache. `warmbuild start` turns it back on.\n" +
  `${INSTALLED_SETTING}\n`;

// Worktrees get sockets <slots>/0.sock … <slots>/63.sock; the rest share the main socket and are
// only counted in the total.
export const SLOTS = 64;
export const slotSockets = (dir: string) =>
  new Map(Array.from({ length: SLOTS }, (_, slot) => [join(dir, `${slot}.sock`), String(slot)]));

// Xcode's `:identifier` operator: every character other than a letter, digit or underscore
// becomes an underscore, and a leading digit gets one in front.
export const xcodeIdentifier = (text: string) => {
  const identifier = text.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(identifier) ? `_${identifier}` : identifier;
};

const SlotTableFile = Schema.Record(Schema.String, Schema.Number);
export type SlotTable = Record<string, number>;

export const readSlots = Effect.fn("readSlots")(function* (paths: DevPaths) {
  const table: SlotTable = { ...(yield* readJsonIfPresent(paths.slotTable, SlotTableFile)) };
  return table;
});

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

// Worktrees Xcode can tell apart by identifier: printable ASCII (Xcode may treat other characters
// differently), no spaces, and no other worktree with the same identifier.
const slottable = (worktrees: ReadonlyArray<string>) => {
  const byIdentifier = Arr.groupBy(worktrees, xcodeIdentifier);
  return worktrees.filter(
    (worktree) =>
      PRINTABLE_ASCII.test(worktree) &&
      !/\s/.test(worktree) &&
      byIdentifier[xcodeIdentifier(worktree)]!.length === 1,
  );
};

const validSlot = (slot: number | undefined): slot is number =>
  slot !== undefined && slot >= 0 && slot < SLOTS;

// Keeps each worktree's slot while it exists and gives new worktrees free ones, while there are.
export const slotTable = (previous: Readonly<SlotTable>, worktrees: ReadonlyArray<string>) => {
  const usable = slottable(worktrees);
  const table: SlotTable = {};
  const taken = new Set<number>();
  for (const worktree of usable) {
    const slot = previous[worktree];
    if (validSlot(slot) && !taken.has(slot)) {
      table[worktree] = slot;
      taken.add(slot);
    }
  }
  const free = Arr.range(0, SLOTS - 1).filter((slot) => !taken.has(slot));
  const newcomers = usable.filter((worktree) => table[worktree] === undefined);
  for (const [worktree, slot] of Arr.zip(newcomers, free)) {
    table[worktree] = slot;
  }
  return table;
};

export const assignSlots = Effect.fn("assignSlots")(function* (
  paths: DevPaths,
  worktrees: ReadonlyArray<string>,
) {
  const previous = yield* readSlots(paths);
  const table = slotTable(previous, worktrees);
  if (JSON.stringify(table) !== JSON.stringify(previous)) {
    yield* writeState(paths.slotTable, JSON.stringify(table, null, 2));
  }
  return table;
});

export const CAS_PATH = "$(WARMBUILD_DERIVED_DATA)/CompilationCache.noindex";

const SERVICE_PATH_SETTING = "COMPILATION_CACHE_REMOTE_SERVICE_PATH=";

const slotSettings = (paths: DevPaths, slots: Readonly<SlotTable>) =>
  Object.entries(slots).map(
    ([worktree, slot]) =>
      `WARMBUILD_SOCKET_${xcodeIdentifier(worktree)}=${join(paths.slots, `${slot}.sock`)}`,
  );

const xcconfigLine = (setting: string) => {
  const at = setting.indexOf("=");
  return `${setting.slice(0, at)} = ${setting.slice(at + 1)}`;
};

export const xcconfigText = (
  paths: DevPaths,
  projects: ReadonlyMap<string, string>,
  slots: Readonly<SlotTable> = {},
) => {
  const sockets = slotSettings(paths, slots);
  const socket = sockets.length
    ? `$(WARMBUILD_SOCKET_$(WARMBUILD_CHECKOUT:identifier):default=${paths.socket})`
    : paths.socket;
  const settings = xcodebuildSettings({
    socket,
    // Each DerivedData folder keeps its own on-disk cache, where Xcode keeps it without Warmbuild.
    // One shared folder would answer a worktree's lookups with what another worktree fetched, out
    // of the server's sight, and `status` could not count them; the server's store is shared
    // instead.
    casPath: CAS_PATH,
    workspace: SOURCE_ROOT,
    projects,
  });
  const withSockets = settings.flatMap((setting) =>
    setting.startsWith(SERVICE_PATH_SETTING) ? [...sockets, setting] : [setting],
  );
  return [
    "// Written by warmbuild; `warmbuild stop` empties it. Same settings as the GitHub Action,",
    "// except that each build maps its own checkout (found from SRCROOT) to /tmp/warmbuild/src.",
    ...withSockets.map(xcconfigLine),
    INSTALLED_SETTING,
    "",
  ].join("\n");
};

// Returns true when the file changed.
export const writeXcconfig = Effect.fn("writeXcconfig")(function* (
  paths: DevPaths,
  enabled: boolean,
  projects: ReadonlyMap<string, string> = new Map(),
  slots: Readonly<SlotTable> = {},
) {
  if (enabled) {
    yield* writeState(paths.projects, JSON.stringify(Object.fromEntries(projects), null, 2));
  }
  const text = enabled ? xcconfigText(paths, projects, slots) : DISABLED;
  return yield* writeIfChanged(paths.xcconfig, text).pipe(Effect.orDie);
});

export const xcconfigEnabled = Effect.fn("xcconfigEnabled")(function* (paths: DevPaths) {
  const text = yield* readTextIfPresent(paths.xcconfig);
  return text?.includes("COMPILATION_CACHE_REMOTE_SERVICE_PATH") ?? false;
});

const CELLAR_NODE = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/;

// An absolute node path that survives upgrades: Homebrew's versioned Cellar path disappears with
// the next `brew upgrade node`, its opt link does not.
export const stableNode = Effect.fn("stableNode")(function* (node: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const real = yield* fileSystem.realPath(node).pipe(Effect.orDie);
  const match = CELLAR_NODE.exec(real);
  if (!match) return real;
  const opt = `${match[1]}/opt/${match[2]}/bin/node`;
  const optTarget = yield* realPathIfPresent(opt);
  return optTarget === real ? opt : real;
});

const copyProgram = (source: string, paths: DevPaths) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const installed = yield* realPathIfPresent(paths.program);
    if (source === resolve(paths.program) || source === installed) return;
    const temporary = `${paths.program}.${process.pid}.tmp`;
    yield* fileSystem.copyFile(source, temporary);
    yield* fileSystem.rename(temporary, paths.program);
  });

// The argv that starts the installed CLI: the binary alone, or node and the bundle.
export const launcher = (paths: DevPaths, node: string): ReadonlyArray<string> =>
  paths.kind === "binary" ? [paths.program] : [node, paths.program];

const PROGRAM_MODE = 0o755;

// The single binary is the command itself. A bundle left from a Node.js install goes, so that
// Homebrew's wrapper (which prefers a newer ~/.warmbuild bundle) does not run a stale one.
const installBinary = (paths: DevPaths, source: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* copyProgram(source, paths);
    yield* fileSystem.chmod(paths.program, PROGRAM_MODE);
    yield* fileSystem.remove(paths.bundle, { force: true });
    return { launcher: launcher(paths, "") };
  });

// The bundle, and a `warmbuild` wrapper with an absolute node path, so the LaunchAgent and Xcode
// scheme actions do not depend on a shell's PATH.
const installBundle = (paths: DevPaths, source: string, node: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* copyProgram(source, paths);
    const nodePath = yield* stableNode(node);
    yield* fileSystem.writeFileString(
      paths.command,
      `#!/bin/sh\nexec "${nodePath}" "${paths.program}" "$@"\n`,
    );
    yield* fileSystem.chmod(paths.command, PROGRAM_MODE);
    return { launcher: launcher(paths, nodePath) };
  });

// Copies the running program to ~/.warmbuild/bin (install.sh puts it there already). `program`
// is the running binary or bundle; `node` runs a bundle.
export const install = Effect.fn("install")(function* (
  paths: DevPaths,
  program: string = paths.kind === "binary" ? process.execPath : process.argv[1]!,
  node: string = process.execPath,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const source = yield* fileSystem.realPath(program);
  yield* fileSystem.makeDirectory(paths.bin, { recursive: true });
  if (paths.kind === "binary") return yield* installBinary(paths, source);
  return yield* installBundle(paths, source, node);
}, Effect.orDie);

// The installed program's hash. The daemon records the one it runs, so `start` after an update
// (install.sh, self-update or a new copy) restarts it on the new version.
export const programHash = Effect.fn("programHash")(function* (paths: DevPaths) {
  const bytes = yield* readBytesIfPresent(paths.program);
  return bytes ? createHash("sha256").update(bytes).digest("hex") : "";
});

const RunningFile = Schema.Struct({ bundle: Schema.optional(Schema.String) });

export const readRunningHash = Effect.fn("readRunningHash")(function* (paths: DevPaths) {
  return (yield* readJsonIfPresent(paths.running, RunningFile))?.bundle ?? "";
});

export const writeRunningHash = (paths: DevPaths, hash: string) =>
  writeState(paths.running, JSON.stringify({ bundle: hash }));

const xml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const launchAgentPlist = (
  paths: DevPaths,
  start: ReadonlyArray<string>,
  write: boolean,
) => {
  const args = [...start, "daemon", ...(write ? ["--write"] : [])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join("\n")}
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

// launchd can be slow to answer on a busy Mac, but never this slow when it works.
const LAUNCHCTL_TIMEOUT = "30 seconds";

// The exit code of /bin/launchctl; -1 when it could not run or timed out.
export const launchctl = (args: ReadonlyArray<string>) =>
  runCommand("/bin/launchctl", args, { timeout: LAUNCHCTL_TIMEOUT }).pipe(
    Effect.map((result) => result.exitCode),
    Effect.orElseSucceed(() => -1),
  );

// The user's GUI login session, where LaunchAgents run (uid 501 is the first macOS user).
export const guiDomain = () => `gui/${process.getuid?.() ?? 501}`;

// `launchctl print` names the running process on a line of its own: "\tpid = 68903".
const LAUNCHD_PID_LINE = /^\s*pid = (\d+)$/m;

export const parseLaunchdPid = (printed: string): number | undefined => {
  const match = LAUNCHD_PID_LINE.exec(printed);
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

// The process launchd runs for the LaunchAgent, known before that process has booted far enough
// to write its own pid file; undefined when the agent is not loaded or not running.
export const launchdAgentPid = Effect.fn("launchdAgentPid")(function* () {
  const target = `${guiDomain()}/${AGENT_LABEL}`;
  const printed = yield* outputIfSucceeds("/bin/launchctl", ["print", target], {
    timeout: LAUNCHCTL_TIMEOUT,
  });
  return printed === undefined ? undefined : parseLaunchdPid(printed);
});

// Counters of the last build. The server runs for days, so a build is a burst of cache traffic:
// activity after IDLE_MS of quiet starts a new one.
export const IDLE_MS = 20_000;

type Counters = Record<StatName, number>;

// A counter an older version did not write (a last-build.json from before an update) is 0.
const Counter = Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0)));
const counterFields = Object.fromEntries(statNames.map((name) => [name, Counter])) as {
  readonly [K in StatName]: typeof Counter;
};
const CountersSchema = Schema.Struct(counterFields);
const TagCountersSchema = Schema.Struct({ hits: Schema.Number, misses: Schema.Number });

export interface LastBuild {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly counters: Counters;
}
const LastBuildSchema = Schema.Struct({
  startedAt: Schema.Number,
  endedAt: Schema.Number,
  counters: CountersSchema,
});

export interface Tracker {
  previous?: Counters;
  base?: Counters;
  changedAt: number;
  last?: LastBuild;
}

const same = (a: Counters, b: Counters) => statNames.every((name) => a[name] === b[name]);

const difference = (snapshot: Counters, base: Counters) =>
  Object.fromEntries(statNames.map((name) => [name, snapshot[name] - base[name]])) as Counters;

// Feeds one snapshot of the server's cumulative counters; returns true when the last build
// changed.
export const track = (tracker: Tracker, snapshot: Counters, now: number): boolean => {
  const previous = tracker.previous;
  tracker.previous = snapshot;
  if (!previous) {
    // The first snapshot after the daemon started: nothing to compare with yet.
    tracker.changedAt = now;
    return false;
  }
  if (same(previous, snapshot)) return false;
  // The server restarted and its counters began again.
  const restarted = statNames.some((name) => snapshot[name] < previous[name]);
  const quietSince = now - tracker.changedAt > IDLE_MS;
  if (restarted || !tracker.base || !tracker.last || quietSince) {
    tracker.base = restarted ? zeroCounters() : previous;
    tracker.last = { startedAt: now, endedAt: now, counters: zeroCounters() };
  }
  tracker.changedAt = now;
  tracker.last = { ...tracker.last, endedAt: now, counters: difference(snapshot, tracker.base) };
  return true;
};

// The build `track` closed by starting a new one: the daemon only knows a build ended when the
// next begins. Its duration runs from its first lookup to its last.
export const closedBuild = (before: LastBuild | undefined, after: LastBuild | undefined) => {
  if (!before || !after || after.startedAt === before.startedAt) return undefined;
  const lookups = summarize(before.counters);
  return {
    hits: lookups.hits,
    misses: lookups.misses,
    durationMs: before.endedAt - before.startedAt,
  };
};

export const summarize = (counters: Counters) => {
  const hits = counters.kvLocalHits + counters.kvRemoteHits;
  const lookups = hits + counters.kvMisses;
  return {
    hits,
    misses: counters.kvMisses,
    hitRate: lookups === 0 ? 0 : hits / lookups,
    remoteHits: counters.kvRemoteHits,
    localHits: counters.kvLocalHits,
    mbDown: counters.bytesDown / 1e6,
    mbUp: counters.bytesUp / 1e6,
    httpFailures: counters.httpFailures,
    failedRequests: failedRequests(counters),
  };
};

export const readLastBuild = (paths: DevPaths) =>
  readJsonIfPresent(paths.lastBuild, LastBuildSchema);

export const writeLastBuild = (paths: DevPaths, last: LastBuild) =>
  writeState(paths.lastBuild, JSON.stringify(last));

const StatsFile = Schema.Struct({
  ...counterFields,
  tags: Schema.optional(Schema.Record(Schema.String, TagCountersSchema)),
});

export const readStats = (paths: DevPaths) => readJsonIfPresent(paths.stats, StatsFile);

// Each worktree's last build, from its slot's running totals: a slot whose counts have not moved
// for IDLE_MS starts a new build when they move again.
export interface WorktreeBuild {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly hits: number;
  readonly misses: number;
}
const WorktreeBuildsFile = Schema.Record(
  Schema.String,
  Schema.Struct({
    startedAt: Schema.Number,
    endedAt: Schema.Number,
    hits: Schema.Number,
    misses: Schema.Number,
  }),
);

interface SlotState {
  // The totals when its current build began, the last totals, and when they last moved.
  base: TagCounters;
  last: TagCounters;
  changedAt: number;
  build?: WorktreeBuild;
}

export interface SlotTracker {
  slots: Map<string, SlotState>;
}

const NO_COUNTS: TagCounters = { hits: 0, misses: 0 };

const sameCounts = (a: TagCounters, b: TagCounters) => a.hits === b.hits && a.misses === b.misses;

// Counts from before the daemon saw this slot (a restart of the server resets them to zero, so a
// first sight right after a start is a build that just began).
const firstSight = (totals: TagCounters, now: number): SlotState => ({
  base: NO_COUNTS,
  last: totals,
  changedAt: now,
  build: { startedAt: now, endedAt: now, hits: totals.hits, misses: totals.misses },
});

const advanceSlot = (slot: SlotState, totals: TagCounters, now: number) => {
  const restarted = totals.hits < slot.last.hits || totals.misses < slot.last.misses;
  if (restarted || now - slot.changedAt > IDLE_MS || !slot.build) {
    slot.base = restarted ? NO_COUNTS : slot.last;
    slot.build = { startedAt: now, endedAt: now, hits: 0, misses: 0 };
  }
  slot.last = totals;
  slot.changedAt = now;
  slot.build = {
    ...slot.build,
    endedAt: now,
    hits: totals.hits - slot.base.hits,
    misses: totals.misses - slot.base.misses,
  };
};

// Returns the slots whose current build changed.
export const trackSlots = (
  tracker: SlotTracker,
  tags: Readonly<Record<string, TagCounters>>,
  now: number,
): Array<string> => {
  const changed: Array<string> = [];
  for (const [tag, totals] of Object.entries(tags)) {
    const slot = tracker.slots.get(tag);
    if (!slot) {
      tracker.slots.set(tag, firstSight(totals, now));
      changed.push(tag);
    } else if (!sameCounts(slot.last, totals)) {
      advanceSlot(slot, totals, now);
      changed.push(tag);
    }
  }
  return changed;
};

export const readWorktreeBuilds = Effect.fn("readWorktreeBuilds")(function* (paths: DevPaths) {
  const builds: Record<string, WorktreeBuild> = {
    ...(yield* readJsonIfPresent(paths.worktreeBuilds, WorktreeBuildsFile)),
  };
  return builds;
});

export const writeWorktreeBuilds = (
  paths: DevPaths,
  builds: Readonly<Record<string, WorktreeBuild>>,
) => writeState(paths.worktreeBuilds, JSON.stringify(builds));

const ModeFile = Schema.Struct({ write: Schema.Boolean });

export const readMode = Effect.fn("readMode")(function* (paths: DevPaths) {
  return (yield* readJsonIfPresent(paths.mode, ModeFile)) ?? { write: false };
});

export const writeMode = (paths: DevPaths, write: boolean) =>
  writeState(paths.mode, JSON.stringify({ write }));

// The daemon's ready signal: its pid and bundle, so `start` does not take an older daemon's (or a
// stale file) for the one it just started.
const ReadySchema = Schema.Struct({ pid: Schema.Number, bundle: Schema.String });
export type Ready = typeof ReadySchema.Type;

export const writeReady = (paths: DevPaths, ready: Ready) =>
  writeState(paths.ready, JSON.stringify(ready));

export const readReady = (paths: DevPaths) => readJsonIfPresent(paths.ready, ReadySchema);

const readPidFile = (paths: DevPaths) =>
  Effect.map(readTextIfPresent(paths.pid), (text) =>
    text === undefined ? undefined : Number(text),
  );

// True while `pid` is the daemon the pid file names: a daemon that a newer one replaced must not
// empty the xcconfig or remove the pid file on its way out.
export const ownsPidFile = Effect.fn("ownsPidFile")(function* (
  paths: DevPaths,
  pid: number = process.pid,
) {
  return (yield* readPidFile(paths)) === pid;
});

// Whether the installed bundle's daemon is up: the ready signal names a live process running this
// bundle, which is the one in the pid file.
export const daemonReady = Effect.fn("daemonReady")(function* (paths: DevPaths, bundle?: string) {
  const expected = bundle ?? (yield* programHash(paths));
  const ready = yield* readReady(paths);
  if (ready === undefined || ready.bundle !== expected) return false;
  if (!(yield* isAlive(ready.pid))) return false;
  if (!(yield* ownsPidFile(paths, ready.pid))) return false;
  return yield* xcconfigEnabled(paths);
});

// The pid in the pid file while that process exists.
export const runningPid = Effect.fn("runningPid")(function* (paths: DevPaths) {
  const pid = yield* readPidFile(paths);
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return undefined;
  return (yield* isAlive(pid)) ? pid : undefined;
});

// ~/.warmbuild/config.json, edited by hand or by `start` (repositories that declined the include).
// Keys this version does not know are kept when `start` rewrites it.
const DevConfigFile = Schema.StructWithRest(
  Schema.Struct({
    autoUpdate: Schema.optional(Schema.Boolean),
    noInclude: Schema.optional(Schema.Array(Schema.String)),
    // The local tier's size cap, as `warmbuild gc --max-size` takes it (e.g. "20G").
    maxSize: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type DevConfig = typeof DevConfigFile.Type;

export const readConfig = Effect.fn("readConfig")(function* (paths: DevPaths) {
  const config: DevConfig = (yield* readJsonIfPresent(paths.config, DevConfigFile)) ?? {};
  return config;
});

export const updateConfig = Effect.fn("updateConfig")(function* (
  paths: DevPaths,
  change: (config: DevConfig) => DevConfig,
) {
  const config = yield* readConfig(paths);
  yield* writeState(paths.config, `${JSON.stringify(change(config), null, 2)}\n`);
});

// The xcodebuilds the daemon saw, newest last: where each built, with which DerivedData, whether
// XCODE_XCCONFIG_FILE was set, and whether its worktree asked the cache anything while it ran.
// `warmbuild doctor` and `status` read it to explain a low hit rate.
const SeenBuildSchema = Schema.Struct({
  pid: Schema.Number,
  worktree: Schema.optional(Schema.UndefinedOr(Schema.String)),
  project: Schema.optional(Schema.UndefinedOr(Schema.String)),
  derivedData: Schema.optional(Schema.UndefinedOr(Schema.String)),
  xcconfigEnv: Schema.optional(Schema.UndefinedOr(Schema.Boolean)),
  // The cache settings were on its command line (`warmbuild run`): it needs no xcconfig.
  settingsInArgs: Schema.optional(Schema.UndefinedOr(Schema.Boolean)),
  startedAt: Schema.Number,
  endedAt: Schema.optional(Schema.Number),
  // undefined: the worktree has no socket of its own, so it cannot be told.
  asked: Schema.optional(Schema.UndefinedOr(Schema.Boolean)),
});
export type SeenBuild = typeof SeenBuildSchema.Type;

export const seenBuildsPath = (paths: DevPaths) => join(paths.home, "builds-seen.json");

export const readSeenBuilds = Effect.fn("readSeenBuilds")(function* (paths: DevPaths) {
  const builds = yield* readJsonIfPresent(seenBuildsPath(paths), Schema.Array(SeenBuildSchema));
  return [...(builds ?? [])];
});

export const writeSeenBuilds = (paths: DevPaths, builds: ReadonlyArray<SeenBuild>) =>
  writeState(seenBuildsPath(paths), JSON.stringify(builds));
