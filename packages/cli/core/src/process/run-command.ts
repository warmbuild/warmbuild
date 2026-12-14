import { spawn as spawnNode } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { Duration, Effect, Schema, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

export class CommandError extends Schema.TaggedError<CommandError>()("CommandError", {
  message: Schema.String,
  command: Schema.String,
  reason: Schema.Literals(["NotStarted", "Exited", "TimedOut", "Signalled"]),
  exitCode: Schema.optional(Schema.Number),
}) {}

export interface RunOptions {
  readonly cwd?: string | undefined;
  readonly timeout?: Duration.Input | undefined;
  readonly input?: string | undefined;
  readonly env?: Record<string, string | undefined> | undefined;
  readonly stderr?: "ignore" | "capture" | undefined;
}

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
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

// `detached: false` keeps every child in the CLI's process group: Ctrl-C reaches it, and
// stopping the daemon's group stops its server too.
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

export const runCommand = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<CommandResult, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  withTimeout(spawnAndCollect(command, args, options), command, args, options).pipe(
    Effect.map(textResult),
  );

export const commandOutput = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<string, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const result = yield* runCommand(command, args, options);
    if (result.exitCode !== 0) return yield* exitedError(command, args, result);
    return result.stdout;
  });

export const runCommandBytes = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<BytesResult, CommandError, ChildProcessSpawner.ChildProcessSpawner> =>
  withTimeout(spawnAndCollect(command, args, options), command, args, options);

export const outputIfSucceeds = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
): Effect.Effect<string | undefined, never, ChildProcessSpawner.ChildProcessSpawner> =>
  commandOutput(command, args, options).pipe(
    Effect.map((stdout): string | undefined => stdout),
    Effect.orElseSucceed(() => undefined),
  );

export const runInTerminal = (
  command: string,
  args: ReadonlyArray<string>,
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

// The platform ChildProcess cannot hand a child a file descriptor of its own, and this child
// must keep writing after the CLI exits, so this one spawn goes through node directly.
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
