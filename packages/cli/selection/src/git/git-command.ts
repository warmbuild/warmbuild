import { Effect, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { type CommandError, runCommand } from "@warmbuild/core/process/run-command";

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  message: Schema.String,
}) {}

interface GitResult<Output> {
  readonly exitCode: number;
  readonly stdout: Output;
  readonly stderr: string;
}

type GitRun<Output> = Effect.Effect<
  GitResult<Output>,
  CommandError,
  ChildProcessSpawner.ChildProcessSpawner
>;

const commandFailed = (args: ReadonlyArray<string>, error: CommandError) =>
  new GitError({ message: `git ${args.join(" ")}: ${error.message}` });

const gitFailed = (args: ReadonlyArray<string>, stderr: string) => {
  const firstLine = stderr.trim().split("\n")[0];
  return new GitError({ message: `git ${args.join(" ")}: ${firstLine}` });
};

export const checked =
  (args: ReadonlyArray<string>) =>
  <Output>(run: GitRun<Output>) =>
    Effect.gen(function* () {
      const result = yield* run.pipe(Effect.mapError((error) => commandFailed(args, error)));
      if (result.exitCode !== 0) return yield* gitFailed(args, result.stderr);
      return result.stdout;
    });

export const git = (repo: string, args: ReadonlyArray<string>) =>
  runCommand("git", ["-C", repo, ...args], { stderr: "capture" }).pipe(checked(args));

export const gitIfSucceeds = (repo: string, args: ReadonlyArray<string>) =>
  git(repo, args).pipe(Effect.orElseSucceed((): string | null => null));

export const gitSucceeds = (repo: string, args: ReadonlyArray<string>) =>
  runCommand("git", ["-C", repo, ...args], { stderr: "capture" }).pipe(
    Effect.map((result) => result.exitCode === 0),
    Effect.orElseSucceed(() => false),
  );
