import { loadavg } from "node:os";
import { Clock, Console, Effect } from "effect";
import { agentPlistPath, currentDevPaths, type DevPaths } from "../dev.ts";
import { daemonReady, readMode, runningPid } from "./state.ts";
import { launchdAgentPid } from "../launch-agent.ts";
import { programHash } from "../program-install.ts";
import { EXIT_ERROR, EXIT_OK, EXIT_TIMEOUT } from "@warmbuild/core/process/exit-codes";
import { exists } from "@warmbuild/core/files";
import { isAlive } from "@warmbuild/core/process/signals";
import type { LaunchdPid } from "./server-state.ts";
import { modeName } from "../cache-mode.ts";
import { SELFTEST_MS, selftestFor } from "./server-selftest.ts";

const isMac = process.platform === "darwin";
const WAIT_MAX_MS = 15 * 60_000;
const WAIT_DEAD_MS = 120_000;
const WAIT_NOTICE_MS = 30_000;
const WAIT_POLL_MS = 500;

export interface WaitOptions {
  readonly maxMs?: number;
  readonly deadMs?: number;
  readonly noticeMs?: number;
  readonly pollMs?: number;
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly launchdPid?: LaunchdPid;
  readonly slowStart?: (starting: Starting) => Effect.Effect<void>;
}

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

export const stillStartingLabel = (starting: Starting) =>
  `Still starting (load ${starting.load}): ${starting.what}…`;

const noLaunchdPid: LaunchdPid = () => Effect.succeed(undefined);

// launchd's process can take minutes to boot and write the pid file on a loaded Mac.
const daemonAlive = Effect.fnUntraced(function* (paths: DevPaths, launchdPid: LaunchdPid) {
  const daemon = yield* runningPid(paths);
  const launchd = yield* launchdPid();
  if (launchd === undefined) return { daemon, launchd: undefined };
  const launchdAlive = yield* isAlive(launchd);
  return { daemon, launchd: launchdAlive ? launchd : undefined };
});

const waitSettings = (options: WaitOptions) => ({
  maxMs: options.maxMs ?? WAIT_MAX_MS,
  deadMs: options.deadMs ?? WAIT_DEAD_MS,
  noticeMs: options.noticeMs ?? WAIT_NOTICE_MS,
  pollMs: options.pollMs ?? WAIT_POLL_MS,
  answers: options.answers ?? selftestFor(SELFTEST_MS),
  launchdPid: options.launchdPid ?? (isMac ? launchdAgentPid : noLaunchdPid),
  slowStart: options.slowStart,
});

type WaitSettings = ReturnType<typeof waitSettings>;

const readyAndAnswering = Effect.fnUntraced(function* (
  paths: DevPaths,
  bundle: string,
  answers: WaitSettings["answers"],
) {
  const ready = yield* daemonReady(paths, bundle);
  if (!ready) return false;
  return yield* answers(paths.socket);
});

export const waitForDaemon = Effect.fn("waitForDaemon")(function* (
  paths: DevPaths,
  options: WaitOptions = {},
) {
  const settings = waitSettings(options);
  const bundle = yield* programHash(paths);
  const started = yield* Clock.currentTimeMillis;
  let seenAt = started;
  let noticed = false;
  while (true) {
    const now = yield* Clock.currentTimeMillis;
    const alive = yield* daemonAlive(paths, settings.launchdPid);
    if (alive.daemon !== undefined || alive.launchd !== undefined) seenAt = now;
    const ready = yield* readyAndAnswering(paths, bundle, settings.answers);
    if (ready) return "ready" as const;
    if (now - seenAt > settings.deadMs) return "dead" as const;
    if (now - started > settings.maxMs) return "starting" as const;
    const slow = now - started > settings.noticeMs;
    const starting = startingOf(alive.launchd, alive.daemon);
    if (slow && settings.slowStart) yield* settings.slowStart(starting);
    if (slow && !settings.slowStart && !noticed) {
      noticed = true;
      yield* Console.log(stillStarting(starting));
    }
    yield* Effect.sleep(settings.pollMs);
  }
});

const turnedOff = Effect.fnUntraced(function* (paths: DevPaths) {
  const pid = yield* runningPid(paths);
  if (pid !== undefined) return false;
  const plist = yield* agentPlistPath;
  const installed = yield* exists(plist);
  return !installed;
});

export const devWait = Effect.fn("devWait")(function* (
  timeoutMs: number,
  options: WaitOptions = {},
) {
  const paths = yield* currentDevPaths;
  const off = yield* turnedOff(paths);
  if (off) {
    yield* Console.error("warmbuild: the cache is off (warmbuild start turns it on)");
    return EXIT_ERROR;
  }
  const waitOptions = { noticeMs: Number.POSITIVE_INFINITY, ...options, maxMs: timeoutMs };
  const ready = yield* waitForDaemon(paths, waitOptions);
  if (ready === "ready") {
    const mode = yield* readMode(paths);
    yield* Console.log(`Warmbuild: on (${modeName(mode.write)})`);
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
