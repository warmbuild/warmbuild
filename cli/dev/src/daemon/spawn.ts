import type { DevPaths } from "../dev.ts";
import { spawnDetached } from "@warmbuild/core/process/run-command";

const daemonArgs = (write: boolean) => ["daemon", ...(write ? ["--write"] : [])];

export const spawnDaemonOutsideLaunchd = (
  start: ReadonlyArray<string>,
  paths: DevPaths,
  write: boolean,
) => spawnDetached(start[0]!, [...start.slice(1), ...daemonArgs(write)], paths.log);
