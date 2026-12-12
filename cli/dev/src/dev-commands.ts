import { loadavg } from "node:os";
import { resolve } from "node:path";
import { Cause, Clock, Console, Effect, Fiber, FileSystem, Option, Schedule } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { readAccount } from "@warmbuild/auth/credentials";
import {
  AGENT_LABEL,
  agentPlistPath,
  assignSlots,
  closedBuild,
  programHash,
  currentDevPaths,
  daemonReady,
  type DevPaths,
  gitCheckout,
  guiDomain,
  IDLE_MS,
  install,
  type LastBuild,
  launchAgentPlist,
  launcher,
  launchAgentsDir,
  launchctl,
  launchdAgentPid,
  linkRepo,
  ownsPidFile,
  type ProjectScans,
  readConfig,
  readLastBuild,
  readMode,
  readProjects,
  readRepos,
  readRunningHash,
  readSeenBuilds,
  readSlots,
  readStats,
  readWorktreeBuilds,
  runningPid,
  linkedWorktrees,
  scanLinked,
  writeLinked,
  type SeenBuild,
  type SlotTable,
  type SlotTracker,
  summarize,
  track,
  trackSlots,
  type Tracker,
  updateConfig,
  type WorktreeBuild,
  writeLastBuild,
  writeMode,
  writeReady,
  writeRunningHash,
  writeSeenBuilds,
  writeWorktreeBuilds,
  writeXcconfig,
  xcconfigEnabled,
} from "./dev.ts";
import {
  DISK_MEASURE_EVERY_MS,
  type DiskUsage,
  measureDiskUsage,
  readDiskUsage,
} from "./disk-usage.ts";
import { localMissCostMs, rememberColdBuild } from "@warmbuild/report/cold-builds";
import {
  type CiFillState,
  type Check,
  checkLines,
  ciFillNotices,
  ciFillState,
  diagnose,
  type DoctorProgress,
  doctorSummary,
  firstProblem,
  lowHitRate,
} from "./doctor.ts";
import { estimatedSavedMs } from "@warmbuild/core/saved-line";
import { home, launchdServiceName, searchPath } from "@warmbuild/core/environment-variables";
import { EXIT_ERROR, EXIT_OK, EXIT_TIMEOUT } from "@warmbuild/core/exit-codes";
import { exists, removeIfPresent, readTextIfPresent } from "@warmbuild/core/files";
import { linkSourceRoot, SOURCE_ROOT } from "@warmbuild/xcode/flags";
import { freeDiskBytes, isDiskLow, readSweepSummary } from "@warmbuild/cas/local-tier-gc";
import {
  compilersRunning,
  type RunningBuild,
  runningXcodebuilds,
  worktreeOfBuild,
} from "@warmbuild/xcode/local-builds";
import { isAlive, sendSignal, exitProcess } from "@warmbuild/core/process-signals";
import {
  describePlan,
  ensureProjectInclude,
  harmfulOverrides,
  INCLUDE_LINE,
  type IncludeScans,
  packagesNote,
  type Plan,
  syncLinkedIncludes,
} from "./project-include.ts";
import { quietly } from "@warmbuild/core/quiet";
import { STEP_NAME } from "./reminder.ts";
import { outputIfSucceeds, spawnDetached } from "@warmbuild/core/run-command";
import {
  ensureXcconfigInProfile,
  type ProfileChoice,
  profileNotices,
  xcconfigExport,
} from "./shell-profile.ts";
import { xcodeRestartLine } from "./xcode-restart.ts";
import { keepXcconfigInLaunchd, launchdOutcomeLine } from "./launchd-environment.ts";
import { selftest } from "@warmbuild/cas/selftest";
import { type LaunchdPid, pidOf, serves, type ServerState, serverState } from "./server-state.ts";
import {
  formatStatus,
  projectLines,
  STATUS_SCHEMA_VERSION,
  type StatusReport,
  statusJson,
} from "./status-report.ts";
import {
  type Field,
  fieldLines,
  headerLine,
  type Notice,
  noticesLines,
  Output,
  printLines,
  type Style,
  type Wait,
  waiting,
  waitingWith,
} from "@warmbuild/core/terminal-output";
import { supervise } from "./supervisor.ts";
import { addProjectSetup } from "./team-commands.ts";
import { update, updateDue } from "./update.ts";
import { VERSION } from "@warmbuild/core/version";
import { type Repo, repoOf } from "@warmbuild/xcode/worktrees";

const isMac = process.platform === "darwin";
// How long a selftest call may take: on a Mac under heavy load (swapping, load average in the
// hundreds) a healthy server can take seconds to answer.
const SELFTEST_MS = 10_000;
// `status` answers at once: a live daemon's server that takes longer is reported as slow to
// answer, still running.
const STATUS_SELFTEST_MS = 2000;
// How often the daemon looks at its server, its counters and the running builds.
const TICK = "2 seconds";
// How often the daemon lists the linked repositories' worktrees and projects into the xcconfig
// (`start` and `link` also write it at once), and looks for running xcodebuilds.
const SCAN_MS = 5_000;
// How often the daemon asks whether the daily update check is due.
const UPDATE_CHECK_MS = 10 * 60_000;
// How often the daemon looks for a new bundle installed beside it.
const BUNDLE_CHECK_MS = 30_000;
// `builds-seen.json` keeps this many builds: enough for doctor to find the last one per worktree.
const SEEN_BUILDS_KEPT = 40;

const selftestFor = (timeoutMs: number) => (socket: string) =>
  Effect.scoped(selftest(socket, timeoutMs));

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---- the daemon

interface BuildWatch {
  readonly paths: DevPaths;
  readonly worktrees: ReadonlyArray<string>;
  readonly running: ReadonlyArray<RunningBuild>;
  // The builds running at the last look, by pid.
  readonly seen: Map<number, SeenBuild>;
  readonly slots: Readonly<SlotTable>;
}

// Whether a finished build's worktree asked the cache anything while it ran. Undefined when the
// worktree has no socket of its own, so it cannot be told.
const askedDuring = (
  build: SeenBuild,
  builds: Readonly<Record<string, { readonly endedAt: number }>>,
  slots: Readonly<SlotTable>,
) => {
  const counted = build.worktree !== undefined && slots[build.worktree] !== undefined;
  if (!counted) return undefined;
  const last = builds[build.worktree!];
  return last !== undefined && last.endedAt >= build.startedAt;
};

const finishGoneBuilds = (watch: BuildWatch, now: number) =>
  Effect.gen(function* () {
    const runningPids = new Set(watch.running.map((build) => build.pid));
    const gone = [...watch.seen.values()].filter((build) => !runningPids.has(build.pid));
    if (gone.length === 0) return [];
    const builds = yield* readWorktreeBuilds(watch.paths);
    for (const build of gone) watch.seen.delete(build.pid);
    return gone.map(
      (build): SeenBuild => ({
        ...build,
        endedAt: now,
        asked: askedDuring(build, builds, watch.slots),
      }),
    );
  });

const absoluteDerivedData = (build: RunningBuild) =>
  build.derivedData && build.cwd ? resolve(build.cwd, build.derivedData) : build.derivedData;

// Records builds that started since the last look; returns the worktree of the newest one.
const recordNewBuilds = (watch: BuildWatch, now: number) => {
  const started = watch.running.filter((build) => !watch.seen.has(build.pid));
  let newest: string | undefined;
  for (const build of started) {
    const worktree = worktreeOfBuild(build, watch.worktrees);
    watch.seen.set(build.pid, {
      pid: build.pid,
      worktree,
      project: build.project,
      derivedData: absoluteDerivedData(build),
      xcconfigEnv: build.xcconfigEnv,
      settingsInArgs: build.settingsInArgs,
      startedAt: now,
    });
    newest = worktree ?? newest;
  }
  return { started: started.length, newest };
};

// Points /tmp/warmbuild/src at the checkout of the newest xcodebuild running in a linked worktree
// (keys do not depend on the link, but #filePath and the debugger follow it), and records the
// builds.
const watchBuilds = (watch: BuildWatch) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const finished = yield* finishGoneBuilds(watch, now);
    const { started, newest } = recordNewBuilds(watch, now);
    if (newest && !/\s/.test(newest)) yield* linkSourceRoot(newest);
    if (started === 0 && finished.length === 0) return;
    const kept = (yield* readSeenBuilds(watch.paths)).filter(
      (build) => build.endedAt !== undefined,
    );
    const all = [...kept, ...finished, ...watch.seen.values()].slice(-SEEN_BUILDS_KEPT);
    yield* writeSeenBuilds(watch.paths, all);
  });

interface DaemonOptions {
  readonly url: string;
  readonly write: boolean;
}

// What the daemon's loop remembers from one tick to the next.
interface DaemonState {
  readonly paths: DevPaths;
  readonly options: DaemonOptions;
  readonly url: string;
  // The bundle this daemon runs.
  readonly bundle: string;
  enabled: boolean;
  scannedAt: number;
  readonly scans: ProjectScans;
  readonly includeScans: IncludeScans;
  worktrees: ReadonlyArray<string>;
  readonly seen: Map<number, SeenBuild>;
  running: ReadonlyArray<RunningBuild>;
  // Self-update: the daily check installs a newer bundle; the daemon restarts on it between
  // builds.
  updating: boolean;
  updateCheckedAt: number;
  bundleCheckedAt: number;
  restartPending: boolean;
  restarting: boolean;
  slots: SlotTable;
  readonly slotTracker: SlotTracker;
  readonly tracker: Tracker;
  // When the disk usage was last measured (disk-usage.ts).
  diskMeasuredAt: number;
}

const modeName = (write: boolean) => (write ? "read-write" : "read-only");

// Points builds at the server once it answers, with the projects and slots last found: scanning
// many worktrees on a busy Mac can take minutes, and the next scan refreshes them.
const enableOnceServing = (state: DaemonState) =>
  Effect.gen(function* () {
    if (state.enabled) return;
    if (!(yield* selftestFor(SELFTEST_MS)(state.paths.socket))) return;
    state.enabled = true;
    state.scannedAt = 0;
    const { paths } = state;
    yield* writeXcconfig(paths, true, yield* readProjects(paths), yield* readSlots(paths));
    yield* writeReady(paths, { pid: process.pid, bundle: state.bundle });
    const mode = modeName(state.options.write);
    yield* Console.log(`warmbuild: serving on ${paths.socket} (${mode}), ${state.url}`);
  });

const rescanWorktrees = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (!state.enabled || now - state.scannedAt < SCAN_MS) return;
    state.scannedAt = now;
    const linked = yield* scanLinked(state.paths, state.scans);
    yield* writeLinked(state.paths, linked);
    state.worktrees = linked.worktrees;
    state.slots = yield* assignSlots(state.paths, state.worktrees);
    yield* writeXcconfig(state.paths, true, linked.projects, state.slots);
    // warmbuild.local.xcconfig in every worktree whose project includes it (new worktrees too).
    yield* syncLinkedIncludes(state.worktrees, state.paths.xcconfig, state.includeScans);
  });

const updateOutcome = (state: DaemonState) =>
  update(state.paths).pipe(
    Effect.flatMap((result) =>
      Console.log(
        result.kind === "installed"
          ? `warmbuild: installed ${result.to} (sha256 ${result.sha256}); restarting on it ` +
              "between builds"
          : `warmbuild: ${result.version} is the latest release`,
      ),
    ),
    Effect.catch((error) => Console.error(`warmbuild: update check failed: ${error.message}`)),
    Effect.ensuring(
      Effect.sync(() => {
        state.updating = false;
      }),
    ),
  );

// The daily update check, in the background: a slow download must not hold up the loop.
const checkForUpdate = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (state.updating || now - state.updateCheckedAt <= UPDATE_CHECK_MS) return;
    state.updateCheckedAt = now;
    const config = yield* readConfig(state.paths);
    if (config.autoUpdate === false || !(yield* updateDue(state.paths))) return;
    state.updating = true;
    yield* Effect.forkDetach(updateOutcome(state));
  });

// A new bundle (the daily update, warmbuild update, or install.sh): restart on it once no build
// runs.
const noticeNewBundle = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (state.restartPending || now - state.bundleCheckedAt <= BUNDLE_CHECK_MS) return;
    state.bundleCheckedAt = now;
    const installed = yield* programHash(state.paths);
    if (installed && installed !== state.bundle) state.restartPending = true;
  });

const buildsQuiet = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (state.running.length > 0 || now - state.tracker.changedAt <= IDLE_MS) return false;
    return !(isMac && (yield* compilersRunning));
  });

// Stops this daemon's server with SIGTERM; the daemon then starts the new bundle.
const restartWhenQuiet = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    if (!state.restartPending || state.restarting || !state.enabled) return;
    if (!(yield* buildsQuiet(state, now))) return;
    state.restarting = true;
    yield* Console.log("warmbuild: restarting on the new version (no build is running)");
    yield* sendSignal(process.pid, "SIGTERM");
  });

const slotOwners = (slots: Readonly<SlotTable>) =>
  new Map(Object.entries(slots).map(([worktree, slot]) => [String(slot), worktree]));

const recordCounters = (state: DaemonState, now: number) =>
  Effect.gen(function* () {
    const stats = yield* readStats(state.paths);
    if (!stats) return;
    const before = state.tracker.last;
    const lastChanged = track(state.tracker, stats, now);
    if (lastChanged && state.tracker.last) yield* writeLastBuild(state.paths, state.tracker.last);
    const closed = closedBuild(before, state.tracker.last);
    if (closed) yield* rememberColdBuild(state.paths.store, closed);
    const changed = stats.tags ? trackSlots(state.slotTracker, stats.tags, now) : [];
    if (changed.length === 0) return;
    const owners = slotOwners(state.slots);
    const builds = yield* readWorktreeBuilds(state.paths);
    for (const tag of changed) {
      const worktree = owners.get(tag);
      const build = state.slotTracker.slots.get(tag)?.build;
      if (worktree && build) builds[worktree] = build;
    }
    yield* writeWorktreeBuilds(state.paths, builds);
  });

const watchRunningBuilds = (state: DaemonState) =>
  Effect.gen(function* () {
    if (!isMac) return;
    state.running = yield* runningXcodebuilds;
    if (!state.enabled) return;
    yield* watchBuilds({
      paths: state.paths,
      worktrees: state.worktrees,
      running: state.running,
      seen: state.seen,
      slots: state.slots,
    });
  });

const tick = (state: DaemonState) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* enableOnceServing(state);
    yield* rescanWorktrees(state, now);
    yield* watchRunningBuilds(state);
    yield* checkForUpdate(state, now);
    yield* noticeNewBundle(state, now);
    yield* restartWhenQuiet(state, now);
    yield* recordCounters(state, now);
  }).pipe(
    Effect.catchCause((cause) => Console.error(`warmbuild: ${messageOf(Cause.squash(cause))}`)),
  );

// How often the daemon makes sure launchd gives apps XCODE_XCCONFIG_FILE: an app opened within
// this long after a failed `launchctl setenv` builds without the cache.
const LAUNCHD_CHECK = "1 minute";

// launchctl setenv does not survive a reboot; the LaunchAgent's daemon sets it at every login, and
// again whenever it is missing. In a fiber of its own: launchctl can take long on a busy Mac.
const keepLaunchdEnvironment = (paths: DevPaths) =>
  Effect.gen(function* () {
    const outcome = yield* keepXcconfigInLaunchd(paths.xcconfig);
    const line = launchdOutcomeLine(outcome, paths.xcconfig);
    if (line !== undefined) yield* Console.log(line);
  });

// How often the daemon's disk fiber looks whether a measurement is due.
const DISK_CHECK = "1 minute";

// Measures the local tier and each worktree's DerivedData every DISK_MEASURE_EVERY_MS, once the
// worktrees have been scanned. In a fiber of its own: du can take minutes, the tick must not wait.
const measureDiskWhenDue = (state: DaemonState) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const scanned = state.scannedAt > 0;
    if (!scanned || now - state.diskMeasuredAt < DISK_MEASURE_EVERY_MS) return;
    state.diskMeasuredAt = now;
    yield* measureDiskUsage(state.paths, state.worktrees, now);
  }).pipe(
    Effect.catch((error) => Console.error(`warmbuild: disk usage not measured: ${error.message}`)),
  );

const serveArgs = (
  paths: DevPaths,
  url: string,
  write: boolean,
  maxSize: string | undefined,
) => [
  "--socket",
  paths.socket,
  "--dir",
  paths.store,
  "--url",
  url,
  "--stats",
  paths.stats,
  "--slots",
  paths.slots,
  ...(write ? [] : ["--read-only"]),
  ...(maxSize === undefined ? [] : ["--max-size", maxSize]),
];

const daemonArgs = (write: boolean) => ["daemon", ...(write ? ["--write"] : [])];

// Starts the installed CLI's daemon in the background, outside launchd.
const spawnDaemon = (start: ReadonlyArray<string>, paths: DevPaths, write: boolean) =>
  spawnDetached(start[0]!, [...start.slice(1), ...daemonArgs(write)], paths.log);

// Only this user may read the home.
const HOME_MODE = 0o700;

// The home holds the socket, the log and the compiled results of private source: this user's only.
const makePrivateDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const options = { recursive: true, mode: HOME_MODE };
    yield* fileSystem.makeDirectory(directory, options).pipe(Effect.orDie);
    // Not ours to change (a WARMBUILD_HOME someone else set up): leave it.
    yield* fileSystem.chmod(directory, HOME_MODE).pipe(Effect.ignore);
  });

const prepareDaemon = (paths: DevPaths) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* makePrivateDirectory(paths.home);
    yield* fileSystem.writeFileString(paths.pid, String(process.pid)).pipe(Effect.orDie);
    yield* removeIfPresent(paths.ready);
    yield* removeIfPresent(paths.stats);
    yield* removeIfPresent(paths.linked);
    const bundle = yield* programHash(paths);
    yield* writeRunningHash(paths, bundle);
    yield* removeIfPresent(paths.worktreeBuilds);
    return bundle;
  });

const initialState = (
  paths: DevPaths,
  options: DaemonOptions,
  url: string,
  bundle: string,
  now: number,
): DaemonState => ({
  paths,
  options,
  url,
  bundle,
  enabled: false,
  scannedAt: 0,
  scans: new Map(),
  includeScans: new Map(),
  worktrees: [],
  seen: new Map(),
  running: [],
  updating: false,
  updateCheckedAt: 0,
  bundleCheckedAt: now,
  restartPending: false,
  restarting: false,
  slots: {},
  slotTracker: { slots: new Map() },
  tracker: { changedAt: 0 },
  diskMeasuredAt: 0,
});

// A newer daemon that replaced this one owns the xcconfig and the pid file now.
const releaseIfOwner = (paths: DevPaths) =>
  Effect.gen(function* () {
    if (!(yield* ownsPidFile(paths))) return;
    yield* writeXcconfig(paths, false);
    yield* removeIfPresent(paths.ready);
    yield* removeIfPresent(paths.pid);
  });

// launchd starts the LaunchAgent again by itself (KeepAlive); without it, start the new bundle
// here.
const startNewBundle = (state: DaemonState) =>
  Effect.gen(function* () {
    if ((yield* launchdServiceName) === AGENT_LABEL) return;
    const start = launcher(state.paths, process.execPath);
    yield* spawnDaemon(start, state.paths, state.options.write).pipe(Effect.ignore);
  });

// The LaunchAgent's process: supervises the cache server and keeps the xcconfig, the slots and
// the build records up to date. Exits with the server's exit code.
export const runDaemon = Effect.fn("runDaemon")(function* (options: DaemonOptions) {
  const paths = yield* currentDevPaths;
  const bundle = yield* prepareDaemon(paths);
  const account = yield* readAccount();
  const url = account?.cacheUrl || options.url;
  const state = initialState(paths, options, url, bundle, yield* Clock.currentTimeMillis);
  const code = yield* Effect.scoped(
    Effect.gen(function* () {
      // Interruptible, though the daemon command runs uninterruptibly: the loop ends with the
      // scope.
      const loop = Effect.repeat(tick(state), Schedule.fixed(TICK));
      yield* Effect.forkScoped(Effect.interruptible(loop));
      const diskLoop = Effect.repeat(measureDiskWhenDue(state), Schedule.spaced(DISK_CHECK));
      yield* Effect.forkScoped(Effect.interruptible(diskLoop));
      if (isMac) {
        const launchdLoop = Effect.repeat(
          keepLaunchdEnvironment(paths),
          Schedule.spaced(LAUNCHD_CHECK),
        );
        yield* Effect.forkScoped(Effect.interruptible(launchdLoop));
      }
      const { maxSize } = yield* readConfig(paths);
      return yield* supervise(serveArgs(paths, url, options.write, maxSize));
    }),
  );
  yield* releaseIfOwner(paths);
  if (state.restarting) {
    yield* startNewBundle(state);
    return yield* exitProcess(0);
  }
  return yield* exitProcess(code);
});

// ---- start, stop, link

// How often `start` and `stop` look whether a process is gone or the daemon is ready.
const POLL = "500 millis";
// The server flushes before it exits; with read-only that is quick, with a large upload not.
const DAEMON_EXIT_MS = 150_000;
const KILLED_EXIT_MS = 10_000;
const STRAY_EXIT_MS = 15_000;
const PGREP_TIMEOUT = "10 seconds";
// launchctl bootstrap fails now and then right after a bootout; it works on a later try.
const BOOTSTRAP_ATTEMPTS = 5;
const BOOTSTRAP_RETRY = "1 second";

const waitUntil = <R>(ms: number, check: Effect.Effect<boolean, never, R>) =>
  Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + ms;
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (yield* check) return true;
      yield* Effect.sleep(POLL);
    }
    return false;
  });

const gone = (pid: number) => Effect.map(isAlive(pid), (alive) => !alive);

const allGone = (pids: ReadonlyArray<number>) =>
  Effect.map(Effect.forEach(pids, isAlive), (alive) => !alive.includes(true));

const signalAll = (pids: ReadonlyArray<number>, signal: "SIGTERM" | "SIGKILL") =>
  Effect.forEach(pids, (pid) => sendSignal(pid, signal), { discard: true });

// `serve` processes on this Mac's socket that no daemon stops any more: an older daemon's server
// left behind when the daemon was killed.
const strayServers = (paths: DevPaths) =>
  Effect.gen(function* () {
    const output = yield* outputIfSucceeds("pgrep", ["-f", `serve --socket ${paths.socket}`], {
      timeout: PGREP_TIMEOUT,
    });
    return (output ?? "")
      .split("\n")
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
  });

const stopDaemon = (pid: number) =>
  Effect.gen(function* () {
    yield* sendSignal(pid, "SIGTERM");
    if (yield* waitUntil(DAEMON_EXIT_MS, gone(pid))) return;
    // Its process group holds its server too.
    yield* sendSignal(-pid, "SIGKILL");
    yield* sendSignal(pid, "SIGKILL");
    yield* waitUntil(KILLED_EXIT_MS, gone(pid));
  });

// Stops the running daemon, whichever version it is, and waits until it and its server are gone.
const stopRunning = (paths: DevPaths) =>
  Effect.gen(function* () {
    const pid = yield* runningPid(paths);
    if (isMac) yield* launchctl(["bootout", `${guiDomain()}/${AGENT_LABEL}`]);
    if (pid) yield* stopDaemon(pid);
    const stray = yield* strayServers(paths);
    yield* signalAll(stray, "SIGTERM");
    if (!(yield* waitUntil(STRAY_EXIT_MS, allGone(stray)))) yield* signalAll(stray, "SIGKILL");
    yield* removeIfPresent(paths.ready);
    if ((yield* runningPid(paths)) === undefined) yield* removeIfPresent(paths.pid);
  });

export interface WaitOptions {
  // Gives up (still starting) after this long.
  readonly maxMs?: number;
  // Gives up (dead) once no daemon has run for this long.
  readonly deadMs?: number;
  // Says that it waits after this long.
  readonly noticeMs?: number;
  readonly pollMs?: number;
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  // The process launchd runs for the LaunchAgent, before it wrote its pid file.
  readonly launchdPid?: LaunchdPid;
  // Told what it waits for on every poll past `noticeMs` (start's spinner). Without it the notice
  // is printed once.
  readonly slowStart?: (starting: Starting) => Effect.Effect<void>;
}

// A busy Mac can take minutes to start node, the server and the first scan.
const WAIT_MAX_MS = 15 * 60_000;
const WAIT_DEAD_MS = 120_000;
const WAIT_NOTICE_MS = 30_000;
const WAIT_POLL_MS = 500;

// What start waits for: launchd's process (booting, not yet in the pid file) or the daemon that
// has not answered yet, and how loaded the Mac is, so a long wait is not a blind one.
export interface Starting {
  readonly what: string;
  readonly load: string;
}

const startingOf = (launchd: number | undefined, daemon: number | undefined): Starting => ({
  what:
    daemon === undefined && launchd !== undefined
      ? `launchd started it (pid ${launchd}), and it has not finished booting`
      : "it has not answered yet",
  load: loadavg()[0]?.toFixed(0) ?? "?",
});

const stillStarting = (starting: Starting) =>
  `warmbuild: the cache server is still starting: ${starting.what}; this Mac is busy ` +
  `(load ${starting.load}). Waiting for it…`;

// The spinner's line: the load first, so a narrow terminal cuts the least of it.
export const stillStartingLabel = (starting: Starting) =>
  `Still starting (load ${starting.load}): ${starting.what}…`;

const noLaunchdPid: LaunchdPid = () => Effect.succeed(undefined);

// Whether a daemon is alive: the one in the pid file, or the process launchd started for the
// LaunchAgent. On a loaded Mac the latter can take minutes to boot and write the pid file, and
// counting only the pid file made start give up on a daemon that was on its way.
const daemonAlive = (paths: DevPaths, launchdPid: LaunchdPid) =>
  Effect.gen(function* () {
    const daemon = yield* runningPid(paths);
    const launchd = yield* launchdPid();
    const launchdAlive = launchd !== undefined && (yield* isAlive(launchd));
    return { daemon, launchd: launchdAlive ? launchd : undefined };
  });

// Waits for the daemon's ready signal for as long as a daemon is alive to give it. Gives up after
// `maxMs`, or when no daemon has been running for `deadMs`.
export const waitForDaemon = Effect.fn("waitForDaemon")(function* (
  paths: DevPaths,
  options: WaitOptions = {},
) {
  const maxMs = options.maxMs ?? WAIT_MAX_MS;
  const deadMs = options.deadMs ?? WAIT_DEAD_MS;
  const noticeMs = options.noticeMs ?? WAIT_NOTICE_MS;
  const pollMs = options.pollMs ?? WAIT_POLL_MS;
  const answers = options.answers ?? selftestFor(SELFTEST_MS);
  const launchdPid = options.launchdPid ?? (isMac ? launchdAgentPid : noLaunchdPid);
  const bundle = yield* programHash(paths);
  const started = yield* Clock.currentTimeMillis;
  let seenAt = started;
  let noticed = false;
  while (true) {
    const now = yield* Clock.currentTimeMillis;
    const alive = yield* daemonAlive(paths, launchdPid);
    if (alive.daemon !== undefined || alive.launchd !== undefined) seenAt = now;
    const ready = (yield* daemonReady(paths, bundle)) && (yield* answers(paths.socket));
    if (ready) return "ready" as const;
    if (now - seenAt > deadMs) return "dead" as const;
    if (now - started > maxMs) return "starting" as const;
    const slow = now - started > noticeMs;
    const starting = startingOf(alive.launchd, alive.daemon);
    if (slow && options.slowStart) yield* options.slowStart(starting);
    if (slow && !options.slowStart && !noticed) {
      noticed = true;
      yield* Console.log(stillStarting(starting));
    }
    yield* Effect.sleep(pollMs);
  }
});

// Adds this repository (all its worktrees) to the mapped ones and points the link here.
const linkHere = (paths: DevPaths, dir: string) =>
  Effect.gen(function* () {
    const repo = yield* linkRepo(paths, dir);
    if (!repo) return undefined;
    const link = yield* linkSourceRoot(repo.checkout);
    if (!link.linked) {
      yield* Console.log(
        `warmbuild: could not link ${SOURCE_ROOT} (${link.reason}); #filePath and the ` +
          "debugger will not find sources",
      );
    }
    if (/\s/.test(repo.checkout)) {
      yield* Console.log(
        `warmbuild: ${repo.checkout} has a space in its path; Xcode's prefix maps cannot hold ` +
          "it, so its keys will not match CI",
      );
    }
    return repo;
  });

const sharesRepository = (worktree: string, repo: Repo) =>
  Effect.map(repoOf(worktree), (other) => other?.commonDir === repo.commonDir);

// What `start` does about the project's include line: add it, or (in a terminal) ask first.
export type IncludeChoice = "add" | "ask" | "suggest";

type Ask = (question: string) => Effect.Effect<boolean>;

const includeQuestion = (what: string, packages: ReadonlyArray<string>) => {
  const reach = packages.length
    ? "so Xcode and xcodebuild use Warmbuild for the project's own targets without " +
      "XCODE_XCCONFIG_FILE (its Swift package targets still need it)"
    : "so Xcode and xcodebuild use Warmbuild without XCODE_XCCONFIG_FILE";
  return (
    `Add one line to ${what} ${reach}, and a build step that tells Macs without Warmbuild how ` +
    "to get it? Commit them; those Macs build as before."
  );
};

const addedLine = (changed: ReadonlyArray<string>, stepFiles: ReadonlyArray<string>) => {
  const step = stepFiles.length
    ? ` and the ${STEP_NAME} build step (a warning with the install line on Macs without ` +
      `Warmbuild) to ${stepFiles.join(", ")}`
    : "";
  return `Added ${INCLUDE_LINE} to ${changed.join(", ")}${step}: commit it.`;
};

// Whether to add the include now: always with `add`, after a yes in a terminal with `ask`. A no
// is remembered, so `start` does not ask again in that repository.
const decideToAdd = (
  paths: DevPaths,
  repoRoot: string,
  choice: IncludeChoice,
  ask: Ask | undefined,
  question: string,
) =>
  Effect.gen(function* () {
    if (choice === "add") return true;
    const declined = ((yield* readConfig(paths)).noInclude ?? []).includes(repoRoot);
    if (choice !== "ask" || !ask || declined) return false;
    const yes = yield* ask(question);
    if (!yes) {
      yield* updateConfig(paths, (config) => ({
        ...config,
        noInclude: [...(config.noInclude ?? []), repoRoot],
      }));
    }
    return yes;
  });

const manualNotices = (plans: ReadonlyArray<Plan>): ReadonlyArray<Notice> =>
  plans.flatMap((plan) =>
    plan.kind === "manual"
      ? [
          {
            mark: "warn",
            text:
              `${plan.project}: ${plan.reason}. To use Warmbuild without XCODE_XCCONFIG_FILE, ` +
              "base its configurations on an xcconfig (Project > Info > Configurations) that " +
              `contains: ${INCLUDE_LINE}`,
          } satisfies Notice,
        ]
      : [],
  );

const suggestIncludeNotice = (what: string): Notice => ({
  mark: "warn",
  text: "Builds here need XCODE_XCCONFIG_FILE. Without it:",
  command: "warmbuild start --add-include",
  note: `(adds ${INCLUDE_LINE} to ${what})`,
});

const overrideNotices = (state: IncludeState): ReadonlyArray<Notice> =>
  harmfulOverrides(state.overrides).map((override) => ({
    mark: "warn",
    text:
      `${override.file} sets ${override.names.join(", ")} for the project or its targets, ` +
      "which wins over the include: without XCODE_XCCONFIG_FILE, builds use those values.",
  }));

// What the project's include covers, said first.
const includingNotice = (state: IncludeState, xcconfig: string): Notice => {
  const through = state.including.join(", ");
  if (state.packages.length === 0) {
    const text =
      `Project: includes Warmbuild through ${through}; xcodebuild needs no environment ` +
      "variable.";
    return { mark: "ok", text };
  }
  return {
    mark: "ok",
    text: `Project: includes Warmbuild through ${through}, for the project's own targets only.`,
    more: [packagesNote(state.packages, xcconfig)],
  };
};

type IncludeState = Effect.Success<ReturnType<typeof ensureProjectInclude>>;

// Brings the include line into this checkout's projects, as `choice` says. Returns what to say.
const projectInclude = (
  paths: DevPaths,
  checkout: string,
  repoRoot: string,
  choice: IncludeChoice,
  ask: Ask | undefined,
) =>
  Effect.gen(function* () {
    const notices: Array<Notice> = [];
    const found = yield* ensureProjectInclude(checkout, paths.xcconfig, { add: false });
    let state = found;
    if (found.todo.length) {
      const what = found.todo.map(describePlan).join("; ");
      const question = includeQuestion(what, found.packages);
      const declinedBefore = ((yield* readConfig(paths)).noInclude ?? []).includes(repoRoot);
      const add = yield* decideToAdd(paths, repoRoot, choice, ask, question);
      if (add) {
        const setup = yield* addProjectSetup(checkout, paths);
        state = setup.include;
        notices.push({ mark: "ok", text: addedLine(state.changed, setup.stepFiles) });
        if (found.todo.some((plan) => plan.project.endsWith("project.yml"))) {
          const text = "XcodeGen: run xcodegen once so the project picks it up.";
          notices.push({ mark: "warn", text, command: "xcodegen" });
        }
      } else if (!declinedBefore) {
        notices.push(suggestIncludeNotice(what));
      }
    }
    notices.push(...manualNotices(state.manual));
    const included = state.including.length > 0;
    if (included) notices.push(...overrideNotices(state));
    const first = included ? [includingNotice(state, paths.xcconfig)] : [];
    return { notices: [...first, ...notices], included, packages: state.packages };
  });

const noCheckoutLine = (known: number) =>
  known
    ? `Not in a git checkout: keeping the ${known} linked repositor${known === 1 ? "y" : "ies"} ` +
      "(warmbuild status lists them)."
    : "Not in a git checkout, so no repository is linked yet: run warmbuild start (or warmbuild " +
      "link) in your repository.";

const bootstrapAgent = (plistPath: string) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < BOOTSTRAP_ATTEMPTS; attempt++) {
      if ((yield* launchctl(["bootstrap", guiDomain(), plistPath])) === 0) return true;
      yield* Effect.sleep(BOOTSTRAP_RETRY);
    }
    return false;
  });

// Loads the LaunchAgent when it is not running as it should; false when launchd refused it.
const startAgent = (
  paths: DevPaths,
  start: ReadonlyArray<string>,
  write: boolean,
  running: number | undefined,
  modeChanged: boolean,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const plist = launchAgentPlist(paths, start, write);
    const path = yield* agentPlistPath;
    const current = (yield* readTextIfPresent(path)) ?? "";
    if (running && current === plist && !modeChanged) return true;
    if (running || current) yield* stopRunning(paths);
    yield* fileSystem.makeDirectory(yield* launchAgentsDir, { recursive: true });
    yield* fileSystem.writeFileString(path, plist);
    if (yield* bootstrapAgent(path)) return true;
    yield* Console.log(
      `warmbuild: launchctl could not load ${path}; try warmbuild start --no-agent`,
    );
    return false;
  }).pipe(Effect.orDie);

const startWithoutAgent = (
  paths: DevPaths,
  start: ReadonlyArray<string>,
  write: boolean,
  running: number | undefined,
  modeChanged: boolean,
) =>
  Effect.gen(function* () {
    if (running && !modeChanged) return;
    if (running) yield* stopRunning(paths);
    yield* spawnDaemon(start, paths, write).pipe(Effect.orDie);
  });

const otherWorktrees = (count: number) =>
  count > 0 ? `${count} other worktree${count === 1 ? "" : "s"}` : "future worktrees";

const repositoryFields = (
  checkout: string,
  repo: Repo,
  linked: {
    readonly worktrees: ReadonlyArray<string>;
    readonly projects: ReadonlyMap<string, string>;
    readonly conflicts: ReadonlyArray<string>;
  },
  style: Style,
) =>
  Effect.gen(function* () {
    const shared = yield* Effect.filter(linked.worktrees, (worktree) =>
      sharesRepository(worktree, repo),
    );
    const sharing = `and its ${otherWorktrees(shared.length - 1)}, each as ${SOURCE_ROOT} like CI`;
    const projects = projectLines(linked.projects, style);
    const conflicts = linked.conflicts.length
      ? [
          style.warn("Not mapped (one name at two places, as many worktrees each): ") +
            linked.conflicts.join(", "),
        ]
      : [];
    const fields: ReadonlyArray<Field> = [
      { label: "Repository", value: [checkout, style.dim(sharing)] },
      {
        label: "Projects",
        value: [
          ...(projects.length
            ? projects
            : ["none found yet (the daemon looks again every few seconds)"]),
          ...conflicts,
        ],
      },
    ];
    return fields;
  });

// Xcode reads XCODE_XCCONFIG_FILE from launchd (the daemon set it); xcodebuild in a shell reads
// it from the shell's profile, which `start` edits only as the user chose.
const xcconfigAdvice = (
  paths: DevPaths,
  include: { readonly included: boolean; readonly packages: ReadonlyArray<string> },
  options: StartOptions,
) =>
  Effect.gen(function* () {
    if (include.included && include.packages.length === 0) {
      const advice: Notice = {
        mark: "ok",
        text: "Xcode and xcodebuild read it through the project. Optional, for other projects:",
        command: xcconfigExport(paths.xcconfig),
      };
      return [advice];
    }
    const choice = options.profile ?? "print";
    const outcome = yield* ensureXcconfigInProfile(paths.xcconfig, choice, options.ask);
    const shells = yield* profileNotices(outcome, paths.xcconfig);
    if (!isMac) return shells;
    const restart = yield* xcodeRestartLine(paths);
    const xcode: ReadonlyArray<Notice> = restart ? [{ mark: "warn", text: restart }] : [];
    return [...shells, ...xcode];
  });

export interface StartOptions {
  readonly write: boolean;
  readonly agent: boolean;
  readonly include?: IncludeChoice;
  // Whether `start` may add XCODE_XCCONFIG_FILE to the shell's profile.
  readonly profile?: ProfileChoice;
  readonly ask?: Ask;
  // Print only the one-line result (and never ask).
  readonly quiet?: boolean;
}

const startDaemon = (paths: DevPaths, options: StartOptions, start: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const running = yield* runningPid(paths);
    // Another mode, or a new version installed since the daemon started: restart it.
    const otherMode = (yield* readMode(paths)).write !== options.write;
    const otherBundle =
      running !== undefined && (yield* readRunningHash(paths)) !== (yield* programHash(paths));
    const modeChanged = otherMode || otherBundle;
    yield* writeMode(paths, options.write);
    if (options.agent) return yield* startAgent(paths, start, options.write, running, modeChanged);
    yield* startWithoutAgent(paths, start, options.write, running, modeChanged);
    return true;
  });

const reportNotReady = (paths: DevPaths, ready: "starting" | "dead") =>
  Effect.gen(function* () {
    const { style } = yield* Output;
    const notice: Notice =
      ready === "starting"
        ? {
            mark: "warn",
            text:
              "warmbuild: the cache server is still starting; it turns the cache on by itself " +
              `when it is ready (warmbuild status shows it). See ${paths.log}`,
          }
        : {
            mark: "fail",
            text:
              "warmbuild: the cache server did not start; builds run without it. See " +
              paths.log,
          };
    yield* printLines(noticesLines(style, [notice]));
  });

// The account as a field, or what to do without one.
const accountParts = Effect.gen(function* () {
  const account = yield* readAccount();
  const now = yield* Clock.currentTimeMillis;
  if (account && account.expiresAt >= now) {
    const field: Field = { label: "Account", value: account.tenant };
    return { fields: [field], notices: [] };
  }
  const notice: Notice = {
    mark: "warn",
    text: "Not signed in: builds use only this Mac's cache. Run:",
    command: "warmbuild login",
  };
  return { fields: [], notices: [notice] };
});

const NO_INCLUDE = { notices: [], included: false, packages: [] };

// start asks while the daemon starts; past this it says it could not tell, rather than wait.
const START_CI_TIMEOUT = "4 seconds";

// Whether CI has filled the cache for this checkout; never fails, so start never fails on it.
const lookUpCiFill = (checkout: string | undefined) =>
  Effect.gen(function* () {
    const account = yield* readAccount();
    const now = yield* Clock.currentTimeMillis;
    const signedIn = account !== undefined && account.expiresAt >= now;
    return yield* ciFillState({ checkout, signedIn, timeout: START_CI_TIMEOUT });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.as(Effect.logDebug("start: the CI fill lookup failed", cause), undefined),
    ),
  );

const ciFillOf = (fiber: Fiber.Fiber<CiFillState | undefined>) =>
  Effect.gen(function* () {
    const state = yield* waiting(
      "Asking Warmbuild whether CI has filled the cache…",
      Fiber.join(fiber),
    );
    if (!state) return [];
    return ciFillNotices(state, yield* Clock.currentTimeMillis);
  });

const pathNotices = (paths: DevPaths) =>
  Effect.gen(function* () {
    const onPath = ((yield* searchPath) ?? "").split(":").includes(paths.bin);
    if (onPath) return [];
    const text = `The warmbuild command: add ${paths.bin} to PATH, or call ${paths.command}`;
    return [{ mark: "warn", text } satisfies Notice];
  });

// The daemon started (or already running) and serving, or why not.
// In a terminal a slow start shows what it waits for in the spinner, kept current; plain output
// prints the notice once.
const startAndWait = (
  paths: DevPaths,
  options: StartOptions,
  start: ReadonlyArray<string>,
  wait: Wait,
) =>
  Effect.gen(function* () {
    if (!(yield* startDaemon(paths, options, start))) return "refused" as const;
    const slowStart = (starting: Starting) => wait.relabel(stillStartingLabel(starting));
    return yield* waitForDaemon(paths, wait.animates ? { slowStart } : {});
  });

const STARTING_LABEL = "Starting the cache server…";

// "Warmbuild is on (read-only)."
const onHeader = (write: boolean) =>
  ({ state: "on", title: "Warmbuild is", rest: ` (${modeName(write)}).` }) as const;

// Turns the cache on and says what it did; the exit code.
const turnOn = Effect.fn("turnOn")(function* (options: StartOptions) {
  const { style } = yield* Output;
  const paths = yield* currentDevPaths;
  yield* makePrivateDirectory(paths.home);
  const installed = yield* install(paths);
  const repo = yield* linkHere(paths, process.cwd());
  const checkout = repo?.checkout;
  if (!checkout) yield* Console.log(noCheckoutLine((yield* readRepos(paths)).length));
  // A quiet start prints none of it, so it asks nothing.
  const ciFill = options.quiet ? undefined : yield* Effect.forkChild(lookUpCiFill(checkout));

  const ready = yield* waitingWith(STARTING_LABEL, (wait) =>
    startAndWait(paths, options, installed.launcher, wait),
  );
  if (ready === "refused") return EXIT_ERROR;
  if (ready !== "ready") {
    yield* reportNotReady(paths, ready);
    return ready === "starting" ? EXIT_TIMEOUT : EXIT_ERROR;
  }
  // A running daemon rescans every few seconds; this makes a new repository count right away.
  const linked = yield* scanLinked(paths);
  yield* writeLinked(paths, linked);
  const slots = yield* assignSlots(paths, linked.worktrees);
  yield* writeXcconfig(paths, true, linked.projects, slots);

  const account = yield* accountParts;
  const repository = checkout && repo ? yield* repositoryFields(checkout, repo, linked, style) : [];
  const xcconfig: Field = { label: "xcconfig", value: style.dim(paths.xcconfig) };
  yield* printLines([
    headerLine(style, onHeader(options.write)),
    "",
    ...fieldLines(style, [...account.fields, ...repository, xcconfig]),
  ]);
  // Every other worktree gets its local include from the daemon's next scan; these at once.
  yield* syncLinkedIncludes(linked.worktrees, paths.xcconfig, new Map());
  const choice = options.include ?? "suggest";
  const include =
    checkout && repo
      ? yield* projectInclude(paths, checkout, repo.root, choice, options.ask)
      : NO_INCLUDE;
  const notices = [
    ...account.notices,
    ...include.notices,
    ...(yield* xcconfigAdvice(paths, include, options)),
    ...(yield* pathNotices(paths)),
    ...(ciFill ? yield* ciFillOf(ciFill) : []),
  ];
  if (notices.length) yield* printLines(["", ...noticesLines(style, notices)]);
  return EXIT_OK;
});

// start --quiet's one line, from turnOn's exit code.
const startLine = (code: number, paths: DevPaths, write: boolean) => {
  if (code === EXIT_OK) return `Warmbuild: on (${modeName(write)})`;
  if (code === EXIT_TIMEOUT) return `Warmbuild: starting, not ready yet (see ${paths.log})`;
  return `Warmbuild: off, the cache server did not start (see ${paths.log})`;
};

export const devStart = Effect.fn("devStart")(function* (options: StartOptions) {
  if (!options.quiet) return yield* turnOn(options);
  const paths = yield* currentDevPaths;
  // A quiet start asks nothing: it adds the include only with --add-include, the profile line
  // only with --add-to-profile.
  const include = options.include === "add" ? "add" : "suggest";
  const profile = options.profile === "add" ? "add" : "print";
  const code = yield* quietly(turnOn({ ...options, include, profile }));
  yield* Console.log(startLine(code, paths, options.write));
  return code;
});

const OFF_HEADER = {
  state: "off",
  title: "Warmbuild is",
  rest: ": builds run without the cache. warmbuild start turns it back on.",
} as const;
const QUIET_OFF_LINE = "Warmbuild: off";

const STOPPING_LABEL = "Stopping the cache (the server finishes its uploads)…";

const turnOff = (paths: DevPaths) =>
  Effect.gen(function* () {
    yield* stopRunning(paths);
    if (isMac) {
      yield* removeIfPresent(yield* agentPlistPath);
      yield* launchctl(["unsetenv", "XCODE_XCCONFIG_FILE"]);
    }
    yield* writeXcconfig(paths, false);
    yield* removeIfPresent(paths.pid);
  });

export const devStop = Effect.fn("devStop")(function* (options: { readonly quiet?: boolean } = {}) {
  const paths = yield* currentDevPaths;
  if (options.quiet) {
    yield* turnOff(paths);
    return yield* Console.log(QUIET_OFF_LINE);
  }
  yield* waiting(STOPPING_LABEL, turnOff(paths));
  yield* Console.log(headerLine((yield* Output).style, OFF_HEADER));
});

// ---- wait

// Turned off: no daemon runs and launchd will not start one (`stop` removed the LaunchAgent, or
// it was started with --no-agent and has exited). Nothing is coming, so `wait` need not wait.
const turnedOff = (paths: DevPaths) =>
  Effect.gen(function* () {
    if ((yield* runningPid(paths)) !== undefined) return false;
    return !(yield* exists(yield* agentPlistPath));
  });

// `warmbuild wait`: blocks until the cache serves builds, so `warmbuild wait && xcodebuild …`
// builds with it. The exit code: 0 ready, 124 still not ready after `timeoutMs`, 1 turned off.
export const devWait = Effect.fn("devWait")(function* (
  timeoutMs: number,
  options: WaitOptions = {},
) {
  const paths = yield* currentDevPaths;
  if (yield* turnedOff(paths)) {
    yield* Console.error("warmbuild: the cache is off (warmbuild start turns it on)");
    return EXIT_ERROR;
  }
  // `wait` is asked to wait: no notice that it does.
  const waitOptions = { noticeMs: Number.POSITIVE_INFINITY, ...options, maxMs: timeoutMs };
  const ready = yield* waitForDaemon(paths, waitOptions);
  if (ready === "ready") {
    yield* Console.log(`Warmbuild: on (${modeName((yield* readMode(paths)).write)})`);
    return EXIT_OK;
  }
  if (ready === "starting") {
    const seconds = Math.round(timeoutMs / 1000);
    yield* Console.error(`warmbuild: not ready after ${seconds} s (see ${paths.log})`);
    return EXIT_TIMEOUT;
  }
  yield* Console.error(`warmbuild: the cache server did not start (see ${paths.log})`);
  return EXIT_ERROR;
});

export const devLink = Effect.fn("devLink")(function* (dir: string) {
  const paths = yield* currentDevPaths;
  const repo = yield* linkHere(paths, dir);
  if (!repo) {
    yield* Console.log(`warmbuild: ${dir} is not in a git checkout`);
    return EXIT_ERROR;
  }
  if (yield* xcconfigEnabled(paths)) {
    const linked = yield* scanLinked(paths);
    yield* writeLinked(paths, linked);
    const slots = yield* assignSlots(paths, linked.worktrees);
    yield* writeXcconfig(paths, true, linked.projects, slots);
  }
  yield* Console.log(`${SOURCE_ROOT} → ${repo.checkout}`);
  return EXIT_OK;
});

// ---- status, doctor, update

const sourceRootLink = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return Option.getOrUndefined(yield* Effect.option(fileSystem.readLink(SOURCE_ROOT)));
});

interface Judged {
  readonly hits: number;
  readonly misses: number;
}

export interface StatusOptions {
  readonly json: boolean;
  readonly diagnose?: (network: boolean) => Effect.Effect<ReadonlyArray<Check>>;
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly launchdPid?: LaunchdPid;
}

// The likely cause when the cache is off or the last build hit little.
// The server's state is passed on, so the diagnosis does not wait for its answer a second time.
const diagnosisFor = (
  paths: DevPaths,
  options: StatusOptions,
  server: ServerState,
  judged: Judged | undefined,
  httpFailures: number,
) =>
  Effect.gen(function* () {
    const serving = serves(server);
    const lowHits = judged !== undefined && lowHitRate(judged.hits, judged.misses);
    if (serving && !lowHits && httpFailures === 0) return undefined;
    const network = judged !== undefined && serving;
    const run =
      options.diagnose ??
      ((online: boolean) => diagnose({ paths, cwd: process.cwd(), network: online, server }));
    const checks = yield* run(network).pipe(Effect.option);
    return checks._tag === "Some" ? firstProblem(checks.value) : undefined;
  });

const hitRateOf = (build: { readonly hits: number; readonly misses: number }) => {
  const lookups = build.hits + build.misses;
  return lookups === 0 ? 0 : build.hits / lookups;
};

const diskOf = (usage: DiskUsage | undefined, worktree: string) => {
  const measured = usage?.worktrees.find((entry) => entry.path === worktree);
  return measured ? { bytes: measured.bytes, derivedData: measured.derivedData } : null;
};

const worktreeStatuses = (
  worktrees: ReadonlyArray<string>,
  builds: Readonly<Record<string, WorktreeBuild>>,
  slots: Readonly<SlotTable>,
  usage: DiskUsage | undefined,
) =>
  worktrees.map((worktree) => {
    const build = builds[worktree];
    return {
      path: worktree,
      // Without a slot (more than 64 worktrees, or a path Xcode's identifiers cannot tell apart)
      // a worktree's builds count only in the total.
      counted: slots[worktree] !== undefined,
      lastBuild: build ? { ...build, hitRate: hitRateOf(build) } : null,
      disk: diskOf(usage, worktree),
    };
  });

// The local tier's size at the daemon's last measurement, its cap and the time of the last
// sweep (gc.json in the store), and the disk's free space now.
const localTierStatus = (paths: DevPaths, usage: DiskUsage | undefined) =>
  Effect.gen(function* () {
    const sweep = yield* readSweepSummary(paths.store);
    const freeBytes = (yield* freeDiskBytes(paths.store)) ?? null;
    return {
      path: paths.store,
      bytes: usage?.localTierBytes ?? null,
      measuredAt: usage?.measuredAt ?? null,
      lastGcAt: sweep?.sweptAt ?? null,
      maxBytes: sweep?.maxBytes ?? null,
      freeBytes,
      lowDisk: isDiskLow(freeBytes),
    };
  });

// The last build as `status` shows it, with the time its hits saved (an estimate).
const lastBuildStatus = (last: LastBuild, missCostMs: number) => {
  const summary = summarize(last.counters);
  return {
    startedAt: last.startedAt,
    endedAt: last.endedAt,
    ...summary,
    estimatedSavedMs: estimatedSavedMs(summary.hits, missCostMs),
  };
};

const statusReport = Effect.fn("statusReport")(function* (
  paths: DevPaths,
  options: StatusOptions,
) {
  const now = yield* Clock.currentTimeMillis;
  const server = yield* serverState(paths, {
    timeoutMs: STATUS_SELFTEST_MS,
    ...(options.answers ? { answers: options.answers } : {}),
    ...(options.launchdPid ? { launchdPid: options.launchdPid } : {}),
  });
  const serving = serves(server);
  const account = yield* readAccount();
  const signedIn = account !== undefined && account.expiresAt > now;
  const linked = yield* linkedWorktrees(paths, pidOf(server) !== undefined);
  const builds = yield* readWorktreeBuilds(paths);
  const last = yield* readLastBuild(paths);
  const summary = last ? summarize(last.counters) : undefined;
  const missCostMs = yield* localMissCostMs(paths.store);
  // The build to explain: this checkout's last one, else the last one overall.
  const here = yield* gitCheckout(process.cwd());
  const judged: Judged | undefined = (here ? builds[here] : undefined) ?? summary;
  const httpFailures = summary?.httpFailures ?? 0;
  const diagnosis = yield* diagnosisFor(paths, options, server, judged, httpFailures);
  const usage = yield* readDiskUsage(paths);
  const report: StatusReport = {
    schemaVersion: STATUS_SCHEMA_VERSION,
    generatedAt: now,
    running: serving,
    server: server.kind,
    pid: pidOf(server) ?? null,
    version: VERSION,
    mode: modeName((yield* readMode(paths)).write),
    xcconfig: paths.xcconfig,
    account: signedIn ? account.tenant : null,
    tokenExpiresAt: signedIn ? account.expiresAt : null,
    sourceRoot: (yield* sourceRootLink) ?? null,
    checkouts: linked.worktrees.filter((worktree) => !linked.unmappable.includes(worktree)),
    repositories: linked.repositories,
    projects: Object.fromEntries(linked.projects),
    conflicts: linked.conflicts,
    unmappable: linked.unmappable,
    worktrees: worktreeStatuses(linked.worktrees, builds, yield* readSlots(paths), usage),
    lastBuild: last ? lastBuildStatus(last, missCostMs) : null,
    localTier: yield* localTierStatus(paths, usage),
    diagnosis: diagnosis
      ? { id: diagnosis.id, detail: diagnosis.detail, fix: diagnosis.fix ?? null }
      : null,
  };
  return report;
});

// Exit code 0 when the cache serves builds, 1 when it is off:
// `warmbuild status || warmbuild start`.
export const devStatus = Effect.fn("devStatus")(function* (options: StatusOptions) {
  const paths = yield* currentDevPaths;
  if (options.json) {
    const report = yield* statusReport(paths, options);
    yield* Console.log(statusJson(report));
    return report.running ? EXIT_OK : EXIT_ERROR;
  }
  const report = yield* waiting("Reading the cache's state…", statusReport(paths, options));
  const { style } = yield* Output;
  yield* printLines(formatStatus(report, (yield* home) ?? "", style));
  return report.running ? EXIT_OK : EXIT_ERROR;
});

// Each check is printed as soon as it is known; in a terminal a spinner names the one running.
const diagnoseShowingProgress = (paths: DevPaths, network: boolean) =>
  Effect.gen(function* () {
    const { style } = yield* Output;
    const progress: DoctorProgress = {
      step: waiting,
      found: (checks) => printLines(checkLines(checks, style)),
    };
    const checks = yield* diagnose({ paths, cwd: process.cwd(), network, progress });
    yield* printLines(["", doctorSummary(checks, style)]);
    return checks;
  });

export const devDoctor = Effect.fn("devDoctor")(function* (options: {
  readonly json: boolean;
  readonly offline: boolean;
}) {
  const paths = yield* currentDevPaths;
  const network = !options.offline;
  const checks = options.json
    ? yield* diagnose({ paths, cwd: process.cwd(), network })
    : yield* diagnoseShowingProgress(paths, network);
  if (options.json) yield* Console.log(JSON.stringify(checks, null, 2));
  return checks.some((check) => !check.ok && !check.skipped) ? EXIT_ERROR : EXIT_OK;
});

// A running daemon switches between builds; `update` waits this long for it.
const UPDATE_SWITCH_MS = 10 * 60_000;

// Installs the latest release now; a running daemon restarts on it once no build runs.
export const devUpdate = Effect.fn("devUpdate")(function* (
  options: { readonly waitMs?: number } = {},
) {
  const paths = yield* currentDevPaths;
  const result = yield* update(paths);
  if (result.kind === "current") {
    yield* Console.log(`Warmbuild ${result.version} is the latest release.`);
    return EXIT_OK;
  }
  yield* Console.log(
    `Installed warmbuild ${result.to} (was ${result.from}; sha256 ${result.sha256}).`,
  );
  if ((yield* runningPid(paths)) === undefined) {
    yield* Console.log(
      "The cache is not running; warmbuild start (in your repository) starts it on the new " +
        "version.",
    );
    return EXIT_OK;
  }
  yield* Console.log("The cache restarts on it as soon as no build is running…");
  const hash = yield* programHash(paths);
  const switched = Effect.gen(function* () {
    if ((yield* readRunningHash(paths)) !== hash) return false;
    return yield* daemonReady(paths, hash);
  });
  const ok = yield* waitUntil(options.waitMs ?? UPDATE_SWITCH_MS, switched);
  yield* Console.log(
    ok
      ? `The cache runs ${result.to}.`
      : "A build is still running; the cache switches when it ends (warmbuild status shows the " +
          "version).",
  );
  return EXIT_OK;
});
