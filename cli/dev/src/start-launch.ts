import { Console, Effect, FileSystem } from "effect";
import { agentPlistPath, type DevPaths, launchAgentsDir } from "./dev.ts";
import { guiDomain, launchAgentPlist, launchctl } from "./launch-agent.ts";
import { programHash } from "./program-install.ts";
import { readMode, readRunningHash, runningPid, writeMode } from "./daemon-state.ts";
import { readTextIfPresent } from "@warmbuild/core/files";
import { spawnDaemonOutsideLaunchd } from "./daemon-spawn.ts";
import { stopRunningDaemon } from "./daemon-stop.ts";
import type { StartOptions } from "./start-options.ts";

// launchctl bootstrap fails now and then right after a bootout; it works on a later try.
const BOOTSTRAP_ATTEMPTS = 5;
const BOOTSTRAP_RETRY = "1 second";

const bootstrapAgent = (plistPath: string) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < BOOTSTRAP_ATTEMPTS; attempt++) {
      if ((yield* launchctl(["bootstrap", guiDomain(), plistPath])) === 0) return true;
      yield* Effect.sleep(BOOTSTRAP_RETRY);
    }
    return false;
  });

const startAgent = (
  paths: DevPaths,
  start: ReadonlyArray<string>,
  write: boolean,
  running: number | undefined,
  modeChanged: boolean,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const plist = launchAgentPlist(paths, start, write);
    const path = yield* agentPlistPath;
    const current = (yield* readTextIfPresent(path)) ?? "";
    if (running && current === plist && !modeChanged) return true;
    if (running || current) yield* stopRunningDaemon(paths);
    yield* fileSystem.makeDirectory(yield* launchAgentsDir, { recursive: true });
    yield* fileSystem.writeFileString(path, plist);
    if (yield* bootstrapAgent(path)) return true;
    yield* Console.log(
      `warmbuild: launchctl could not load ${path}; try warmbuild start --no-agent`,
    );
    return false;
  }).pipe(Effect.orDie);

const startWithoutAgent = (
  paths: DevPaths,
  start: ReadonlyArray<string>,
  write: boolean,
  running: number | undefined,
  modeChanged: boolean,
) =>
  Effect.gen(function* () {
    if (running && !modeChanged) return;
    if (running) yield* stopRunningDaemon(paths);
    yield* spawnDaemonOutsideLaunchd(start, paths, write).pipe(Effect.orDie);
  });

export const startDaemon = (paths: DevPaths, options: StartOptions, start: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const running = yield* runningPid(paths);
    const otherMode = (yield* readMode(paths)).write !== options.write;
    const otherBundle =
      running !== undefined && (yield* readRunningHash(paths)) !== (yield* programHash(paths));
    const modeChanged = otherMode || otherBundle;
    yield* writeMode(paths, options.write);
    if (options.agent) return yield* startAgent(paths, start, options.write, running, modeChanged);
    yield* startWithoutAgent(paths, start, options.write, running, modeChanged);
    return true;
  });
