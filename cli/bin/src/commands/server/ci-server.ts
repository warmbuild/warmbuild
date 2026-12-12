import { Clock, Console, Duration, Effect, FileSystem, Path } from "effect";
import { EXIT_TIMEOUT } from "@warmbuild/core/process/exit-codes";
import { exists, readTextIfPresent } from "@warmbuild/core/files";
import { isAlive, sendSignal, setExitCode } from "@warmbuild/core/process/signals";
import { selfCommand } from "@warmbuild/core/process/program";
import { spawnDetached } from "@warmbuild/core/process/run-command";
import { serveArgs, type ServeFlags } from "./arguments.ts";
import { waitForServer } from "./wait-for-server.ts";

const CI_SERVER_START_TIMEOUT = Duration.seconds(30);
// A CI job's server takes this long at most to flush its uploads (Server.ts) and exit.
const CI_SERVER_STOP_TIMEOUT = Duration.seconds(150);
const STOP_POLL = Duration.millis(250);

export interface CiServerFlags extends ServeFlags {
  readonly pid: string;
  readonly log: string;
}

export const startCiServer = Effect.fn("startCiServer")(function* (flags: CiServerFlags) {
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  for (const file of [flags.socket, flags.dir, flags.pid, flags.log]) {
    yield* fileSystem.makeDirectory(paths.resolve(file, ".."), { recursive: true });
  }
  const supervisor = selfCommand(["supervise", ...serveArgs(flags), "--pid", flags.pid]);
  yield* spawnDetached(supervisor.command, supervisor.args, flags.log);
  if (yield* waitForServer(flags.socket, CI_SERVER_START_TIMEOUT)) return;
  yield* Console.error(`warmbuild: the server did not start in time; see ${flags.log}`);
  yield* setExitCode(EXIT_TIMEOUT);
});

const readPid = (pidPath: string) =>
  readTextIfPresent(pidPath).pipe(Effect.map((text) => Number(text)));

// The supervisor removes its pid file when the server has flushed and exited. Waiting on the file
// rather than the pid also works when nobody reaps the exited process.
export const stopCiServer = Effect.fn("stopCiServer")(function* (pidPath: string) {
  if (!(yield* exists(pidPath))) return;
  const pid = yield* readPid(pidPath);
  if (!(yield* sendSignal(pid, "SIGTERM"))) return;
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(CI_SERVER_STOP_TIMEOUT);
  while ((yield* Clock.currentTimeMillis) < deadline && (yield* exists(pidPath))) {
    if (!(yield* isAlive(pid))) return;
    yield* Effect.sleep(STOP_POLL);
  }
  if (!(yield* exists(pidPath))) return;
  yield* Console.error("warmbuild: the server has not finished its uploads; it is left running");
  yield* setExitCode(EXIT_TIMEOUT);
});
