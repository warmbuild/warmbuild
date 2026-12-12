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

export const checked =
  (args: ReadonlyArray<string>) =>
  <Output>(run: GitRun<Output>) =>
    run.pipe(
      Effect.mapError(
        (error) => new GitError({ message: `git ${args.join(" ")}: ${error.message}` }),
      ),
      Effect.flatMap((result) => {
        if (result.exitCode === 0) return Effect.succeed(result.stdout);
        const firstLine = result.stderr.trim().split("\n")[0];
        return Effect.fail(new GitError({ message: `git ${args.join(" ")}: ${firstLine}` }));
      }),
    );

export const git = (repo: string, args: ReadonlyArray<string>) =>
  runCommand("git", ["-C", repo, ...args], { stderr: "capture" }).pipe(checked(args));

export const gitIfSucceeds = (repo: string, args: ReadonlyArray<string>) =>
  git(repo, args).pipe(Effect.orElseSucceed((): string | null => null));
