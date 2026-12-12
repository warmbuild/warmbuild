import { spawn as spawnNode } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { Duration, Effect, Schema, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

// Processes the CLI runs (git, xcrun, security, launchctl, ps, …) through the platform's
// ChildProcess. Every child shares the CLI's process group (`detached: false`), as spawnSync's did:
// Ctrl-C reaches it, and stopping the daemon's group stops its server too.

export class CommandError extends Schema.TaggedError<CommandError>()("CommandError", {
  message: Schema.String,
  command: Schema.String,
  // NotStarted: no such program, or it could not be spawned. Exited: a non-zero exit code.
  // TimedOut: killed after the timeout. Signalled: it died of a signal.
  reason: Schema.Literals(["NotStarted", "Exited", "TimedOut", "Signalled"]),
  exitCode: Schema.optional(Schema.Number),
}) {}

export interface RunOptions {
  readonly cwd?: string | undefined;
  // Killed (SIGTERM) after this long, like spawnSync's `timeout`.
  readonly timeout?: Duration.Input | undefined;
  // Written to the child's stdin, which is then closed. Without it stdin is /dev/null.
  readonly input?: string | undefined;
  // Variables added to (or, with undefined, removed from) the CLI's own environment.
  readonly env?: Record<string, string | undefined> | undefined;
  // What happens to the child's stderr: dropped (the default), or kept in the result.
  readonly stderr?: "ignore" | "capture" | undefined;
}

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  // Empty unless `stderr: "capture"`.
  readonly stderr: string;
}

const display = (command: string, args: ReadonlyArray<string>) => [command, ...args].join(" ");

const commandError = (
  command: string,
  args: ReadonlyArray<string>,
  reason: CommandError["reason"],
  detail: string,
  exitCode?: number,
) =>
  new CommandError({
    message: `${display(command, args)}: ${detail}`,
    command: display(command, args),
    reason,
    ...(exitCode === undefined ? {} : { exitCode }),
  });

// A PlatformError from spawning or waiting: no program (or cwd) to start, or a death by signal.
const platformFailure = (
  command: string,
  args: ReadonlyArray<string>,
  error: PlatformError,
): CommandError => {
  const notStarted = error.reason._tag === "NotFound" || error.reason._tag === "BadArgument";
  return commandError(command, args, notStarted ? "NotStarted" : "Signalled", error.message);
};

const collectText = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.mkString(Stream.decodeText(stream));

const concatBytes = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
};

const collectBytes = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Effect.map(Stream.runCollect(stream), concatBytes);

const childOptions = (options: RunOptions): ChildProcess.CommandOptions => ({
  cwd: options.cwd,
  env: options.env,
  extendEnv: true,
  detached: false,
  stdin:
    options.input === undefined
      ? "ignore"
      : { stream: Stream.make(new TextEncoder().encode(options.input)), endOnDone: true },
  stdout: "pipe",
  stderr: options.stderr === "capture" ? "pipe" : "ignore",
});

export interface BytesResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: string;
}

const spawnAndCollect = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions,
): Effect.Effect<BytesResult, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* ChildProcess.make(command, args, childOptions(options));
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collectBytes(handle.stdout), collectText(handle.stderr), handle.exitCode],
        { concurrency: "unbounded" },
      );
      return { exitCode, stdout, stderr };
    }),
  ).pipe(Effect.mapError((error) => platformFailure(command, args, error)));

const withTimeout = <A, R>(
  run: Effect.Effect<A, CommandError, R>,
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions,
): Effect.Effect<A, CommandError, R> => {
  if (options.timeout === undefined) return run;
  const timeout = Duration.fromInputUnsafe(options.timeout);
  return run.pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(
          commandError(command, args, "TimedOut", `timed out after ${Duration.format(timeout)}`),
        ),
    }),
  );
};

const textResult = (result: BytesResult): CommandResult => ({
  exitCode: result.exitCode,
  stdout: new TextDecoder().decode(result.stdout),
  stderr: result.stderr,
});

const exitedError = (
  command: string,
  args: ReadonlyArray<string>,
  result: { readonly exitCode: number; readonly stderr: string },
) => {
  const firstLine = result.stderr.trim().split("\n")[0] ?? "";
  const detail = `exited ${result.exitCode}${firstLine ? `: ${firstLine}` : ""}`;
  return commandError(command, args, "Exited", detail, result.exitCode);
};

// Runs a command to its end and returns its exit code and output. Fails only when it could not
// start, timed out or died of a signal: a non-zero exit is a result, not an error.
export const runCommand = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<CommandResult, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  withTimeout(spawnAndCollect(command, args, options), command, args, options).pipe(
    Effect.map(textResult),
  );

// The command's stdout when it exits 0.
export const commandOutput = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<string, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.flatMap(runCommand(command, args, options), (result) => {
    if (result.exitCode === 0) return Effect.succeed(result.stdout);
    return Effect.fail(exitedError(command, args, result));
  });

// Like runCommand, with stdout as bytes: for output whose lengths count bytes (git's
// `cat-file --batch`), which decoding to text first would break for anything but ASCII.
export const runCommandBytes = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<BytesResult, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  withTimeout(spawnAndCollect(command, args, options), command, args, options);

// stdout when the command exits 0, else undefined: for probes whose failure only means "no".
export const outputIfSucceeds = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<string | undefined, never, ChildProcessSpawner.ChildProcessSpawner> =>
  commandOutput(command, args, options).pipe(
    Effect.map((stdout): string | undefined => stdout),
    Effect.orElseSucceed(() => undefined),
  );

// The exit code of a command that shares the terminal (stdin, stdout and stderr).
export const runInTerminal = (
  command: string,
  args: ReadonlyArray<string>,
  // Variables added to (or, with undefined, removed from) the CLI's own environment.
  env: Record<string, string | undefined> = {},
): Effect.Effect<number, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* ChildProcess.make(command, args, {
        env,
        extendEnv: true,
        detached: false,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      return yield* handle.exitCode;
    }),
  ).pipe(Effect.mapError((error) => platformFailure(command, args, error)));

// Starts a process that outlives the CLI: its own session, stdout and stderr appended to
// `logFile`. The platform ChildProcess cannot hand a child a file descriptor of its own, and the
// child must keep writing after the CLI exits, so this one spawn goes through node directly.
export const spawnDetached = (
  command: string,
  args: ReadonlyArray<string>,
  logFile: string,
): Effect.Effect<void, CommandError> =>
  Effect.try({
    try: () => {
      const log = openSync(logFile, "a");
      try {
        const child = spawnNode(command, [...args], {
          detached: true,
          stdio: ["ignore", log, log],
          env: process.env,
        });
        child.on("error", () => undefined);
        child.unref();
      } finally {
        closeSync(log);
      }
    },
    catch: (cause) => commandError(command, args, "NotStarted", String(cause)),
  });
