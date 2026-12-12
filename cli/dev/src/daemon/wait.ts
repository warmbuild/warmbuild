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
const daemonAlive = (paths: DevPaths, launchdPid: LaunchdPid) =>
  Effect.gen(function* () {
    const daemon = yield* runningPid(paths);
    const launchd = yield* launchdPid();
    const launchdAlive = launchd !== undefined && (yield* isAlive(launchd));
    return { daemon, launchd: launchdAlive ? launchd : undefined };
  });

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

const turnedOff = (paths: DevPaths) =>
  Effect.gen(function* () {
    if ((yield* runningPid(paths)) !== undefined) return false;
    return !(yield* exists(yield* agentPlistPath));
  });

export const devWait = Effect.fn("devWait")(function* (
  timeoutMs: number,
  options: WaitOptions = {},
) {
  const paths = yield* currentDevPaths;
  if (yield* turnedOff(paths)) {
    yield* Console.error("warmbuild: the cache is off (warmbuild start turns it on)");
    return EXIT_ERROR;
  }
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
