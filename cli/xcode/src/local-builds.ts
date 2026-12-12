import { isAbsolute, resolve } from "node:path";
import { Effect } from "effect";
import { outputIfSucceeds, runCommand } from "@warmbuild/core/process/run-command";
import { worktreeOf } from "./worktrees.ts";

// `ps` and `lsof` answer at once; the daemon runs them every few seconds and must not pile up.
const PROBE_TIMEOUT = "5 seconds";

export interface RunningBuild {
  readonly pid: number;
  readonly cwd: string | undefined;
  readonly project: string | undefined;
  readonly derivedData?: string | undefined;
  readonly xcconfigEnv?: boolean | undefined;
  readonly settingsInArgs?: boolean | undefined;
}

const PS_LINE = /^\s*(\d+)\s+(.*)$/;
const XCODEBUILD = /(^|\/)xcodebuild$/;

const SERVICE_PATH_ARGUMENT = "COMPILATION_CACHE_REMOTE_SERVICE_PATH=";

const flagValue = (args: ReadonlyArray<string>, flag: string) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};

// Arguments with spaces cannot be told apart from two arguments; such paths are not mapped anyway.
export const parseXcodebuild = (
  line: string,
): Omit<RunningBuild, "cwd" | "xcconfigEnv"> | undefined => {
  const match = PS_LINE.exec(line);
  if (!match) return undefined;
  const args = match[2]!.split(/\s+/);
  if (!XCODEBUILD.test(args[0] ?? "")) return undefined;
  return {
    pid: Number(match[1]),
    project: flagValue(args, "-workspace") ?? flagValue(args, "-project"),
    derivedData: flagValue(args, "-derivedDataPath"),
    settingsInArgs: args.some((arg) => arg.startsWith(SERVICE_PATH_ARGUMENT)),
  };
};

const cwdOf = (pid: number) =>
  Effect.gen(function* () {
    const result = yield* runCommand("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      timeout: PROBE_TIMEOUT,
    }).pipe(Effect.option);
    if (result._tag === "None") return undefined;
    const name = result.value.stdout.split("\n").find((line) => line.startsWith("n/"));
    return name?.slice(1);
  });

const XCCONFIG_VARIABLE = /(^|\s)XCODE_XCCONFIG_FILE=\S/;

// macOS ps -E appends the environment of the user's own processes to the command line.
export const xcconfigEnvOf = (pid: number) =>
  Effect.gen(function* () {
    const args = ["-E", "-ww", "-p", String(pid), "-o", "command="];
    const output = yield* outputIfSucceeds("ps", args, { timeout: PROBE_TIMEOUT });
    if (!output?.trim()) return undefined;
    return XCCONFIG_VARIABLE.test(output);
  });

// Compilers at work: a build the Xcode app runs shows no xcodebuild process.
export const compilersRunning = Effect.gen(function* () {
  const output = yield* outputIfSucceeds("pgrep", ["-x", "swift-frontend|clang|swift-driver|ld"], {
    timeout: PROBE_TIMEOUT,
  });
  return output !== undefined && output.trim() !== "";
});

const describeBuild = (build: Omit<RunningBuild, "cwd" | "xcconfigEnv">) =>
  Effect.gen(function* () {
    const cwd = yield* cwdOf(build.pid);
    const xcconfigEnv = yield* xcconfigEnvOf(build.pid);
    const running: RunningBuild = { ...build, cwd, xcconfigEnv };
    return running;
  });

export const runningXcodebuilds = Effect.gen(function* () {
  const output = yield* outputIfSucceeds("ps", ["-axww", "-o", "pid=,command="], {
    timeout: PROBE_TIMEOUT,
  });
  const builds = (output ?? "")
    .split("\n")
    .map(parseXcodebuild)
    .filter((build) => build !== undefined);
  return yield* Effect.forEach(builds, describeBuild);
});

export const worktreeOfBuild = (
  build: Pick<RunningBuild, "cwd" | "project">,
  worktrees: ReadonlyArray<string>,
) => {
  if (!build.cwd) return undefined;
  const project = build.project;
  const absoluteProject = project && (isAbsolute(project) ? project : resolve(build.cwd, project));
  return worktreeOf(absoluteProject || build.cwd, worktrees);
};
