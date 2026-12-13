import { Console, Effect, FileSystem, Option } from "effect";
import { Command } from "effect/cli";
import { maxBytesFrom } from "@warmbuild/cas/local-tier/gc";
import { selftest } from "@warmbuild/cas/selftest";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { localTierMaxSize } from "@warmbuild/core/environment-variables";
import { EXIT_ERROR } from "@warmbuild/core/process/exit-codes";
import { removeIfPresent } from "@warmbuild/core/files";
import { exitProcess, setExitCode } from "@warmbuild/core/process/signals";
import { runDaemon } from "@warmbuild/dev/daemon/daemon";
import { supervise } from "@warmbuild/dev/daemon/supervisor";
import { serveArgs, taggedSockets } from "./arguments.ts";
import { serve } from "./on-demand.ts";
import {
  dir,
  maxSize,
  pidFile,
  readOnly,
  slots,
  socket,
  stats,
  url,
  write,
} from "../shared-flags.ts";

export const serveCommand = Command.make(
  "serve",
  { socket, dir, url, stats, readOnly, slots, maxSize },
  (flags) =>
    Effect.gen(function* () {
      const maxBytes = yield* maxBytesFrom([
        Option.getOrUndefined(flags.maxSize),
        yield* localTierMaxSize,
      ]);
      const options = {
        socket: flags.socket,
        dir: flags.dir,
        url: flags.url,
        statsFile: Option.getOrUndefined(flags.stats),
        readOnly: flags.readOnly,
        tagged: taggedSockets(flags.slots),
        maxBytes,
      };
      yield* serve(options, () => exitProcess(0));
    }).pipe(Effect.catchTag("InvalidSize", (error) => reportFailure(error.message))),
).pipe(Command.withDescription("Run the cache server in the foreground"));

export const superviseCommand = Command.make(
  "supervise",
  { socket, dir, url, stats, pid: pidFile },
  (flags) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(flags.pid, String(process.pid));
      const code = yield* supervise(serveArgs(flags));
      yield* removeIfPresent(flags.pid);
      return yield* exitProcess(code);
    }).pipe(Effect.uninterruptible),
).pipe(Command.withDescription("Run the cache server and restart it when it crashes"));

export const daemonCommand = Command.make("daemon", { url, write }, (flags) =>
  runDaemon({ url: flags.url, write: flags.write }).pipe(Effect.uninterruptible),
).pipe(
  Command.withDescription(
    "What the LaunchAgent runs: the supervised server and the xcconfig it keeps current",
  ),
);

export const selftestCommand = Command.make("selftest", { socket }, (flags) =>
  Effect.gen(function* () {
    if (yield* selftest(flags.socket)) return yield* Console.log("ok");
    yield* Console.error(`warmbuild: no cache server answers on ${flags.socket}`);
    yield* setExitCode(EXIT_ERROR);
  }),
).pipe(
  Command.withDescription(
    "Ask the cache server on --socket for one lookup: print ok and exit 0 when it answers, else 1",
  ),
);
