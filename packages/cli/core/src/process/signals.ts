import { Deferred, Effect, Exit, Predicate, Result, type Scope } from "effect";

export type Signal = "SIGTERM" | "SIGINT" | "SIGKILL";

const killResult = (pid: number, signal: Signal | 0) => Result.try(() => process.kill(pid, signal));

export const sendSignal = (pid: number, signal: Signal | 0): Effect.Effect<boolean> =>
  Effect.sync(() => Result.isSuccess(killResult(pid, signal)));

// EPERM means the process exists, under another user.
const isPermissionDenied = (error: unknown) =>
  Predicate.hasProperty(error, "code") && error.code === "EPERM";

export const isAlive = (pid: number): Effect.Effect<boolean> =>
  Effect.sync(() => {
    const probe = killResult(pid, 0);
    return Result.isSuccess(probe) || isPermissionDenied(probe.failure);
  });

const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;

// The handlers stay installed for the whole scope, so a second signal is absorbed too instead of
// killing the process mid-shutdown.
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

// The cache server exits this way before its layers are released: closing idle connections can
// hang, and a server that does not stop holds up the build.
export const exitProcess = (code: number): Effect.Effect<never> =>
  Effect.sync(() => process.exit(code));

export const setExitCode = (code: number): Effect.Effect<void> =>
  Effect.sync(() => {
    process.exitCode = code;
  });
