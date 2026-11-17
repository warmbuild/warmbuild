import { Deferred, Effect, Exit, type Scope } from "effect";

// Signals between the CLI's own processes (the daemon, its supervisor, a CI job's server), by pid.
// The platform ChildProcess signals only the children it spawned; these pids come from pid files.

export type Signal = "SIGTERM" | "SIGINT" | "SIGKILL";

// True when the signal was delivered (the process exists and may be signalled).
export const sendSignal = (pid: number, signal: Signal | 0): Effect.Effect<boolean> =>
  Effect.sync(() => {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  });

// Whether `pid` exists. EPERM means it does, under another user.
export const isAlive = (pid: number): Effect.Effect<boolean> =>
  Effect.sync(() => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  });

const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;

// Completes on the first SIGTERM or SIGINT. The handlers stay installed for the whole scope, so a
// second signal is absorbed too instead of killing the process mid-shutdown.
export const stopRequested: Effect.Effect<Deferred.Deferred<void>, never, Scope.Scope> = Effect.gen(
  function* () {
    const stopped = yield* Deferred.make<void>();
    const onSignal = () => Deferred.doneUnsafe(stopped, Exit.void);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
      }),
      () =>
        Effect.sync(() => {
          for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
        }),
    );
    return stopped;
  },
);

// Ends the process now with `code`. The cache server exits this way before its layers are
// released: closing idle connections can hang, and a server that does not stop holds up the build.
export const exitProcess = (code: number): Effect.Effect<never> =>
  Effect.sync(() => process.exit(code));

// The exit code the CLI ends with once the command's effect completes.
export const setExitCode = (code: number): Effect.Effect<void> =>
  Effect.sync(() => {
    process.exitCode = code;
  });
