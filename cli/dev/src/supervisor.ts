import { Console, Deferred, Duration, Effect } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";
import { selfCommand } from "@warmbuild/core/program";
import { stopRequested } from "@warmbuild/core/process-signals";

// Keeps `serve` running: a crashed server is started again on the same socket and directory, so
// the local tier survives. SIGTERM stops the server (which flushes) and then the supervisor.

export interface SuperviseOptions {
  // Crashes after which the supervisor gives up and exits 1.
  readonly maxRestarts: number;
}

// Enough for a server that crashes now and then over days, few enough to stop a crash loop.
const DEFAULT_MAX_RESTARTS = 20;
// The wait before restart n is FIRST_BACKOFF_MS · 2^min(n, 4), at most MAX_BACKOFF_MS: quick after
// a one-off crash, gentle on a machine where the server cannot start.
const FIRST_BACKOFF_MS = 250;
const BACKOFF_DOUBLINGS = 4;
const MAX_BACKOFF_MS = 4000;

const backoff = (restarts: number) =>
  Duration.millis(
    Math.min(FIRST_BACKOFF_MS * 2 ** Math.min(restarts, BACKOFF_DOUBLINGS), MAX_BACKOFF_MS),
  );

// How a server run ended: its exit code, or the signal that killed it.
type Ending = { readonly code: number } | { readonly signal: string };

const describeEnding = (ending: Ending) => ("code" in ending ? String(ending.code) : ending.signal);

// The platform reports a death by signal as an error whose cause names the signal.
const signalIn = (error: PlatformError) =>
  /signal: '([A-Z0-9]+)'/.exec(String(error.reason.cause))?.[1] ?? "signal";

const serveCommand = (serveArgs: ReadonlyArray<string>) => {
  const serve = selfCommand(["serve", ...serveArgs]);
  return ChildProcess.make(serve.command, serve.args, {
    detached: false,
    extendEnv: true,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
};

// One run of the server, until it exits or a stop is requested. A stop sends it SIGTERM and waits
// for it to flush and exit.
const runServerOnce = (serveArgs: ReadonlyArray<string>, stop: Deferred.Deferred<void>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* serveCommand(serveArgs);
      const ending = server.exitCode.pipe(
        Effect.map((code): Ending => ({ code })),
        Effect.catch((error) => Effect.succeed<Ending>({ signal: signalIn(error) })),
      );
      const stopped = yield* Effect.raceFirst(
        ending.pipe(Effect.map((result) => ({ stopped: false as const, ending: result }))),
        Deferred.await(stop).pipe(Effect.as({ stopped: true as const })),
      );
      if (!stopped.stopped) return stopped;
      yield* Effect.ignore(server.kill({ killSignal: "SIGTERM" }));
      return { stopped: true as const, ending: yield* ending };
    }),
  );

const exitCodeAfterStop = (ending: Ending) => ("code" in ending ? ending.code : 0);

const waitOrStop = (wait: Duration.Duration, stop: Deferred.Deferred<void>) =>
  Effect.raceFirst(
    Effect.sleep(wait).pipe(Effect.as(false)),
    Deferred.await(stop).pipe(Effect.as(true)),
  );

// Runs the server until a stop is requested and returns the exit code for the supervisor: the
// server's own code after a stop, 1 once it crashed more than `maxRestarts` times.
export const supervise = Effect.fn("supervise")(function* (
  serveArgs: ReadonlyArray<string>,
  options: SuperviseOptions = { maxRestarts: DEFAULT_MAX_RESTARTS },
): Effect.fn.Return<number, never, ChildProcessSpawner.ChildProcessSpawner> {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const stop = yield* stopRequested;
      let restarts = 0;
      while (true) {
        const run = yield* runServerOnce(serveArgs, stop).pipe(
          Effect.catch((error) =>
            Effect.succeed({ stopped: false as const, ending: { signal: error.message } }),
          ),
        );
        if (run.stopped) return exitCodeAfterStop(run.ending);
        restarts += 1;
        const ending = describeEnding(run.ending);
        yield* Console.error(
          `warmbuild: server exited (${ending}); restart ${restarts}/${options.maxRestarts}`,
        );
        if (restarts > options.maxRestarts) return 1;
        if (yield* waitOrStop(backoff(restarts), stop)) return 0;
      }
    }),
  );
});
