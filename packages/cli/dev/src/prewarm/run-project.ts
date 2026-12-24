import { dirname } from "node:path";
import { Clock, Duration, Effect, FileSystem, Option, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { commandOutput, outputIfSucceeds } from "@warmbuild/core/process/run-command";
import type { DevPaths } from "../dev.ts";
import { holdingLock } from "./lock.ts";
import { commandText, logPaths, type PrewarmProject } from "./registry.ts";
import {
  type PrewarmRun,
  type ProjectResult,
  readPrewarmResults,
  updateProjectResult,
  withCheck,
  withRun,
} from "./results.ts";

// A cold Debug build and a Release archive of a large app take well under an hour each.
export const PREWARM_TIMEOUT = Duration.hours(3);
const FETCH_TIMEOUT = "5 minutes";
const GIT_TIMEOUT = "30 seconds";

export type Trigger = PrewarmRun["trigger"];

export type PrewarmOutcome =
  | { readonly kind: "up-to-date"; readonly sha: string }
  | { readonly kind: "ran"; readonly run: PrewarmRun };

interface Target {
  readonly sha: string | null;
  readonly message: string | null;
}

const remoteOf = (checkout: string, ref: string) =>
  Effect.gen(function* () {
    const output = yield* outputIfSucceeds("git", ["-C", checkout, "remote"], {
      timeout: GIT_TIMEOUT,
    });
    const remotes = (output ?? "").split("\n").filter((name) => name !== "");
    return remotes.find((remote) => ref.startsWith(`${remote}/`));
  });

const fetchRemote = (checkout: string, remote: string) =>
  commandOutput("git", ["-C", checkout, "fetch", "--quiet", remote], { timeout: FETCH_TIMEOUT });

const revParse = (checkout: string, ref: string) =>
  commandOutput("git", ["-C", checkout, "rev-parse", "--verify", `${ref}^{commit}`], {
    timeout: GIT_TIMEOUT,
  }).pipe(Effect.map((output) => output.trim()));

// The tracked ref as the remote has it now.
export const resolveTarget = (project: PrewarmProject) =>
  Effect.gen(function* () {
    const remote = yield* remoteOf(project.checkout, project.ref);
    if (remote) yield* fetchRemote(project.checkout, remote);
    const sha = yield* revParse(project.checkout, project.ref);
    const target: Target = { sha, message: null };
    return target;
  }).pipe(Effect.catch((error) => Effect.succeed<Target>({ sha: null, message: error.message })));

const rotateLog = (paths: DevPaths, checkout: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const log = logPaths(paths, checkout);
    yield* fileSystem.makeDirectory(dirname(log.current), { recursive: true });
    yield* Effect.ignore(fileSystem.rename(log.current, log.previous));
    return log.current;
  }).pipe(Effect.orDie);

const logHeader = (project: PrewarmProject, sha: string, now: number) =>
  `warmbuild prewarm ${new Date(now).toISOString()}: ${project.ref} at ${sha} in ` +
  `${project.checkout}\n$ ${commandText(project.command)}\n\n`;

const commandEnvironment = (paths: DevPaths, project: PrewarmProject, sha: string) => ({
  PATH: project.path,
  XCODE_XCCONFIG_FILE: paths.xcconfig,
  WARMBUILD_PREWARM: "1",
  WARMBUILD_PREWARM_REF: project.ref,
  WARMBUILD_PREWARM_SHA: sha,
});

const runLogged = (paths: DevPaths, project: PrewarmProject, sha: string, log: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const [program = "", ...args] = project.command;
      const handle = yield* ChildProcess.make(program, args, {
        cwd: project.checkout,
        env: commandEnvironment(paths, project, sha),
        extendEnv: true,
        detached: false,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      yield* Stream.run(handle.all, fileSystem.sink(log, { flag: "a" }));
      return yield* handle.exitCode;
    }),
  );

interface Attempt {
  readonly exitCode: number | null;
  readonly message: string | null;
}

const attemptCommand = (paths: DevPaths, project: PrewarmProject, sha: string, log: string) =>
  runLogged(paths, project, sha, log).pipe(
    Effect.timeoutOption(PREWARM_TIMEOUT),
    Effect.map((exit): Attempt =>
      Option.isSome(exit)
        ? { exitCode: exit.value, message: null }
        : { exitCode: null, message: `timed out after ${Duration.format(PREWARM_TIMEOUT)}` },
    ),
    Effect.catch((error) => Effect.succeed<Attempt>({ exitCode: null, message: error.message })),
  );

const executeCommand = (paths: DevPaths, project: PrewarmProject, sha: string, trigger: Trigger) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const log = yield* rotateLog(paths, project.checkout);
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(log, logHeader(project, sha, startedAt)).pipe(Effect.orDie);
    const attempt = yield* attemptCommand(paths, project, sha, log);
    const endedAt = yield* Clock.currentTimeMillis;
    const run: PrewarmRun = {
      trigger,
      startedAt,
      endedAt,
      ref: project.ref,
      sha,
      outcome: attempt.exitCode === 0 ? "succeeded" : "failed",
      exitCode: attempt.exitCode,
      message: attempt.message,
      log,
    };
    return run;
  });

const unresolvedRun = (
  paths: DevPaths,
  project: PrewarmProject,
  trigger: Trigger,
  target: Target,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const run: PrewarmRun = {
      trigger,
      startedAt: now,
      endedAt: now,
      ref: project.ref,
      sha: null,
      outcome: "failed",
      exitCode: null,
      message: target.message,
      log: logPaths(paths, project.checkout).current,
    };
    return run;
  });

const isUpToDate = (result: ProjectResult | undefined, sha: string) =>
  result?.lastSuccess?.sha === sha;

const recordUpToDate = (paths: DevPaths, project: PrewarmProject, sha: string) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    yield* updateProjectResult(paths, project.checkout, withCheck({ at, sha, upToDate: true }));
    const outcome: PrewarmOutcome = { kind: "up-to-date", sha };
    return outcome;
  });

const runAndRecord = (paths: DevPaths, project: PrewarmProject, sha: string, trigger: Trigger) =>
  Effect.gen(function* () {
    const run = yield* executeCommand(paths, project, sha, trigger);
    yield* updateProjectResult(paths, project.checkout, withRun(run));
    const outcome: PrewarmOutcome = { kind: "ran", run };
    return outcome;
  });

export interface PrewarmOptions {
  readonly trigger: Trigger;
  // Run even when the tracked ref has not moved since the last successful prewarm.
  readonly force: boolean;
}

const prewarmUnlocked = (paths: DevPaths, project: PrewarmProject, options: PrewarmOptions) =>
  Effect.gen(function* () {
    const target = yield* resolveTarget(project);
    if (target.sha === null) {
      const run = yield* unresolvedRun(paths, project, options.trigger, target);
      yield* updateProjectResult(paths, project.checkout, withRun(run));
      const outcome: PrewarmOutcome = { kind: "ran", run };
      return outcome;
    }
    const results = yield* readPrewarmResults(paths);
    const upToDate = isUpToDate(results.projects[project.checkout], target.sha);
    if (upToDate && !options.force) return yield* recordUpToDate(paths, project, target.sha);
    return yield* runAndRecord(paths, project, target.sha, options.trigger);
  });

export const prewarmProject = Effect.fn("prewarmProject")(function* (
  paths: DevPaths,
  project: PrewarmProject,
  options: PrewarmOptions,
) {
  const startedAt = yield* Clock.currentTimeMillis;
  const running = { pid: process.pid, checkout: project.checkout, startedAt };
  return yield* holdingLock(paths, running, prewarmUnlocked(paths, project, options));
});
