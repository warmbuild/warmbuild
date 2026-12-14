import { Effect } from "effect";
import { AGENT_LABEL, guiDomain, launchctl } from "../launch-agent.ts";
import { type DevPaths } from "../dev.ts";
import { runningPid } from "./state.ts";
import { removeIfPresent } from "@warmbuild/core/files";
import { isAlive, sendSignal } from "@warmbuild/core/process/signals";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";
import { pollUntil } from "../poll-until.ts";

const isMac = process.platform === "darwin";
const DAEMON_EXIT_MS = 150_000;
const KILLED_EXIT_MS = 10_000;
const STRAY_EXIT_MS = 15_000;
const PGREP_TIMEOUT = "10 seconds";

const gone = (pid: number) => Effect.map(isAlive(pid), (alive) => !alive);

const allGone = (pids: ReadonlyArray<number>) =>
  Effect.map(Effect.forEach(pids, isAlive), (alive) => !alive.includes(true));

const signalAll = (pids: ReadonlyArray<number>, signal: "SIGTERM" | "SIGKILL") =>
  Effect.forEach(pids, (pid) => sendSignal(pid, signal), { discard: true });

const strayServers = Effect.fnUntraced(function* (paths: DevPaths) {
  const output = yield* outputIfSucceeds("pgrep", ["-f", `serve --socket ${paths.socket}`], {
    timeout: PGREP_TIMEOUT,
  });
  return (output ?? "")
    .split("\n")
    .map(Number)
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
});

const stopDaemon = Effect.fnUntraced(function* (pid: number) {
  yield* sendSignal(pid, "SIGTERM");
  const exited = yield* pollUntil(DAEMON_EXIT_MS, gone(pid));
  if (exited) return;
  // Its process group holds its server too.
  yield* sendSignal(-pid, "SIGKILL");
  yield* sendSignal(pid, "SIGKILL");
  yield* pollUntil(KILLED_EXIT_MS, gone(pid));
});

const stopStrayServers = Effect.fnUntraced(function* (paths: DevPaths) {
  const stray = yield* strayServers(paths);
  yield* signalAll(stray, "SIGTERM");
  const exited = yield* pollUntil(STRAY_EXIT_MS, allGone(stray));
  if (!exited) yield* signalAll(stray, "SIGKILL");
});

export const stopRunningDaemon = Effect.fn("stopRunningDaemon")(function* (paths: DevPaths) {
  const pid = yield* runningPid(paths);
  if (isMac) yield* launchctl(["bootout", `${guiDomain()}/${AGENT_LABEL}`]);
  if (pid) yield* stopDaemon(pid);
  yield* stopStrayServers(paths);
  yield* removeIfPresent(paths.ready);
  const stillRunning = yield* runningPid(paths);
  if (stillRunning === undefined) yield* removeIfPresent(paths.pid);
});
