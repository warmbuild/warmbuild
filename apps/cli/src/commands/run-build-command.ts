import { Clock, Console, Deferred, Duration, Effect, Ref, References } from "effect";
import { Argument, Command } from "effect/cli";
import { xcodeXcconfigFile } from "@warmbuild/core/environment-variables";
import { EXIT_USAGE } from "@warmbuild/core/process/exit-codes";
import { exitProcess, setExitCode } from "@warmbuild/core/process/signals";
import { runInTerminal } from "@warmbuild/core/process/run-command";
import { runEnvironment } from "@warmbuild/core/process/run-environment";
import { Output } from "@warmbuild/core/terminal/output";
import { gitCheckout } from "@warmbuild/dev/linked/repos";
import { linkedSettings } from "./linked-settings.ts";
import { endRunBuild, type RunBuild } from "./run-build-savings.ts";
import { serve } from "./server/on-demand.ts";
import { casPath, dir, socket, url, write } from "./shared-flags.ts";
import { waitForServer } from "./server/wait-for-server.ts";

const NOT_STARTED_EXIT_CODE = 127;
const SIGNALLED_EXIT_CODE = 1;
const RUN_SERVER_START_TIMEOUT = Duration.seconds(15);
// The server exits the process once it has flushed (Server.ts); this only backs that up.
const SERVER_EXIT_BACKSTOP = Duration.seconds(150);

const runWithSettings = (
  program: string,
  args: ReadonlyArray<string>,
  env: Record<string, string | undefined> = {},
) =>
  runInTerminal(program, args, env).pipe(
    Effect.catch((error) =>
      Effect.succeed(error.reason === "NotStarted" ? NOT_STARTED_EXIT_CODE : SIGNALLED_EXIT_CODE),
    ),
  );

const cacheSettings = (flags: { readonly socket: string; readonly casPath: string }) =>
  Effect.gen(function* () {
    // CI maps the repository root, so map the checkout, not the directory the build starts in.
    const checkout = (yield* gitCheckout(process.cwd())) ?? process.cwd();
    return yield* linkedSettings({
      socket: flags.socket,
      casPath: flags.casPath,
      workspace: checkout,
    });
  });

// The build shares the terminal: the server's routine lines stay out of it unless the log level
// was asked for explicitly.
const quietServer = <A, E, R>(server: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const asked = yield* References.MinimumLogLevel;
    const level = asked === "Info" ? "Warn" : asked;
    return yield* Effect.provideService(server, References.MinimumLogLevel, level);
  });

const commandArgument = Argument.String("command").pipe(
  Argument.withDescription("The build to run, after --: xcodebuild and its arguments"),
  Argument.variadic(),
);

export const runBuildCommand = Command.make(
  "run",
  { socket, dir, url, casPath, write, command: commandArgument },
  (flags) =>
    Effect.gen(function* () {
      const [program, ...args] = flags.command;
      if (!program) {
        yield* Console.error("usage: warmbuild run -- xcodebuild …");
        return yield* setExitCode(EXIT_USAGE);
      }
      const buildFinished = yield* Deferred.make<void>();
      const buildExitCode = yield* Ref.make(0);
      const cwd = process.cwd();
      const runBuild = yield* Ref.make<RunBuild>({ args, cwd, startedAt: 0, durationMs: 0 });
      const exitWithBuild = Ref.get(buildExitCode).pipe(Effect.flatMap(exitProcess));
      const endBuild = endRunBuild(flags.dir, runBuild, exitWithBuild);
      const serverOptions = {
        socket: flags.socket,
        dir: flags.dir,
        url: flags.url,
        readOnly: !flags.write,
      };
      const server = serve(serverOptions, endBuild, Deferred.await(buildFinished));
      yield* Effect.forkChild(quietServer(server));
      const ready = yield* waitForServer(flags.socket, RUN_SERVER_START_TIMEOUT);
      if (!ready) {
        yield* Console.error("warmbuild: cache server did not start; building without the cache");
        return yield* exitProcess(yield* runWithSettings(program, args));
      }
      const settings = yield* cacheSettings(flags);
      const environment = runEnvironment(yield* xcodeXcconfigFile);
      if (environment.note) {
        const style = (yield* Output).errorStyle;
        yield* Console.error(`${style.dim("warmbuild:")} ${environment.note}`);
      }
      const startedAt = yield* Clock.currentTimeMillis;
      const exitCode = yield* runWithSettings(program, [...args, ...settings], environment.env);
      yield* Ref.set(buildExitCode, exitCode);
      const durationMs = (yield* Clock.currentTimeMillis) - startedAt;
      yield* Ref.set(runBuild, { args, cwd, startedAt, durationMs });
      yield* Deferred.succeed(buildFinished, undefined);
      yield* Effect.sleep(SERVER_EXIT_BACKSTOP);
      return yield* exitWithBuild;
    }),
).pipe(Command.withDescription("Run a command (xcodebuild) with the cache"));
