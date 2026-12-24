import { Clock, Console, Effect, FileSystem, Schedule } from "effect";
import { readAccount } from "@warmbuild/auth/credentials";
import { AGENT_LABEL } from "../launch-agent.ts";
import { currentDevPaths, type DevPaths } from "../dev.ts";
import { launcher, programHash } from "../program-install.ts";
import { ownsPidFile, writeRunningHash } from "./state.ts";
import { readConfig } from "../dev-config.ts";
import { writeXcconfig } from "../dev-xcconfig.ts";
import { DISK_MEASURE_EVERY_MS, measureDiskUsage } from "../builds/disk-usage.ts";
import { launchdServiceName } from "@warmbuild/core/environment-variables";
import { removeIfPresent } from "@warmbuild/core/files";
import { exitProcess } from "@warmbuild/core/process/signals";
import { keepXcconfigInLaunchd, launchdOutcomeLine } from "./launchd-environment.ts";
import { supervise } from "./supervisor.ts";
import { spawnDaemonOutsideLaunchd } from "./spawn.ts";
import { type DaemonOptions, type DaemonState, initialState } from "./loop-state.ts";
import { tick } from "./tick.ts";
import { makePrivateDirectory } from "../private-directory.ts";
import { prewarmWhenDue } from "../prewarm/scheduled.ts";

const isMac = process.platform === "darwin";
const TICK = "2 seconds";
const LAUNCHD_CHECK = "1 minute";
const DISK_CHECK = "1 minute";
const PREWARM_CHECK = "1 minute";

const keepLaunchdEnvironment = (paths: DevPaths) =>
  Effect.gen(function* () {
    const outcome = yield* keepXcconfigInLaunchd(paths.xcconfig);
    const line = launchdOutcomeLine(outcome, paths.xcconfig);
    if (line !== undefined) yield* Console.log(line);
  });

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

const serveArgs = (paths: DevPaths, url: string, write: boolean, maxSize: string | undefined) => [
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

// A newer daemon that replaced this one owns the xcconfig and the pid file.
const releaseIfStillOwner = Effect.fnUntraced(function* (paths: DevPaths) {
  const owner = yield* ownsPidFile(paths);
  if (!owner) return;
  yield* writeXcconfig(paths, false);
  yield* removeIfPresent(paths.ready);
  yield* removeIfPresent(paths.pid);
});

// launchd starts the LaunchAgent again by itself (KeepAlive).
const startNewBundle = Effect.fnUntraced(function* (state: DaemonState) {
  const serviceName = yield* launchdServiceName;
  if (serviceName === AGENT_LABEL) return;
  const start = launcher(state.paths, process.execPath);
  yield* spawnDaemonOutsideLaunchd(start, state.paths, state.options.write).pipe(Effect.ignore);
});

const forkLoop = <E, R>(loop: Effect.Effect<unknown, E, R>) =>
  Effect.forkScoped(Effect.interruptible(loop));

// Interruptible, though the daemon command runs uninterruptibly: the loops end with the scope.
const superviseWithLoops = (paths: DevPaths, state: DaemonState) =>
  Effect.gen(function* () {
    yield* forkLoop(Effect.repeat(tick(state), Schedule.fixed(TICK)));
    yield* forkLoop(Effect.repeat(measureDiskWhenDue(state), Schedule.spaced(DISK_CHECK)));
    yield* forkLoop(Effect.repeat(prewarmWhenDue(state), Schedule.spaced(PREWARM_CHECK)));
    if (isMac) {
      yield* forkLoop(Effect.repeat(keepLaunchdEnvironment(paths), Schedule.spaced(LAUNCHD_CHECK)));
    }
    const { maxSize } = yield* readConfig(paths);
    return yield* supervise(serveArgs(paths, state.url, state.options.write, maxSize));
  });

export const runDaemon = Effect.fn("runDaemon")(function* (options: DaemonOptions) {
  const paths = yield* currentDevPaths;
  const bundle = yield* prepareDaemon(paths);
  const account = yield* readAccount();
  const url = account?.cacheUrl || options.url;
  const now = yield* Clock.currentTimeMillis;
  const state = initialState(paths, options, url, bundle, now);
  const code = yield* Effect.scoped(superviseWithLoops(paths, state));
  yield* releaseIfStillOwner(paths);
  if (state.restarting) {
    yield* startNewBundle(state);
    return yield* exitProcess(0);
  }
  return yield* exitProcess(code);
});
