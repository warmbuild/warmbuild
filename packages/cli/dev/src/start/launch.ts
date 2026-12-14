import { Console, Effect, FileSystem } from "effect";
import { agentPlistPath, type DevPaths, launchAgentsDir } from "../dev.ts";
import { guiDomain, launchAgentPlist, launchctl } from "../launch-agent.ts";
import { readMode, runningPid, runsInstalledBundle, writeMode } from "../daemon/state.ts";
import { readTextIfPresent } from "@warmbuild/core/files";
import { spawnDaemonOutsideLaunchd } from "../daemon/spawn.ts";
import { stopRunningDaemon } from "../daemon/stop.ts";
import type { StartOptions } from "./options.ts";

// launchctl bootstrap fails now and then right after a bootout; it works on a later try.
const BOOTSTRAP_ATTEMPTS = 5;
const BOOTSTRAP_RETRY = "1 second";

interface Launch {
  readonly paths: DevPaths;
  readonly start: ReadonlyArray<string>;
  readonly write: boolean;
  readonly running: number | undefined;
  readonly modeChanged: boolean;
}

const bootstrapAgent = Effect.fnUntraced(function* (plistPath: string) {
  for (let attempt = 0; attempt < BOOTSTRAP_ATTEMPTS; attempt++) {
    const code = yield* launchctl(["bootstrap", guiDomain(), plistPath]);
    if (code === 0) return true;
    yield* Effect.sleep(BOOTSTRAP_RETRY);
  }
  return false;
});

const startAgent = Effect.fnUntraced(function* (launch: Launch) {
  const { paths, running, modeChanged } = launch;
  const fileSystem = yield* FileSystem.FileSystem;
  const plist = launchAgentPlist(paths, launch.start, launch.write);
  const path = yield* agentPlistPath;
  const installed = yield* readTextIfPresent(path);
  const current = installed ?? "";
  if (running && current === plist && !modeChanged) return true;
  if (running || current) yield* stopRunningDaemon(paths);
  const agentsDirectory = yield* launchAgentsDir;
  yield* fileSystem.makeDirectory(agentsDirectory, { recursive: true });
  yield* fileSystem.writeFileString(path, plist);
  const loaded = yield* bootstrapAgent(path);
  if (loaded) return true;
  yield* Console.log(`warmbuild: launchctl could not load ${path}; try warmbuild start --no-agent`);
  return false;
}, Effect.orDie);

const startWithoutAgent = Effect.fnUntraced(function* (launch: Launch) {
  if (launch.running && !launch.modeChanged) return;
  if (launch.running) yield* stopRunningDaemon(launch.paths);
  yield* spawnDaemonOutsideLaunchd(launch.start, launch.paths, launch.write).pipe(Effect.orDie);
});

export const startDaemon = Effect.fn("startDaemon")(function* (
  paths: DevPaths,
  options: StartOptions,
  start: ReadonlyArray<string>,
) {
  const running = yield* runningPid(paths);
  const mode = yield* readMode(paths);
  const otherMode = mode.write !== options.write;
  const sameBundle = running === undefined ? true : yield* runsInstalledBundle(paths);
  const otherBundle = !sameBundle;
  const modeChanged = otherMode || otherBundle;
  yield* writeMode(paths, options.write);
  const launch: Launch = { paths, start, write: options.write, running, modeChanged };
  if (options.agent) return yield* startAgent(launch);
  yield* startWithoutAgent(launch);
  return true;
});
