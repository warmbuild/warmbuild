import { join } from "node:path";
import { Effect, Schema } from "effect";
import type { DevPaths } from "./dev.ts";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";
import { xcconfigEnvOf } from "@warmbuild/xcode/local-builds";
import { outputIfSucceeds } from "@warmbuild/core/run-command";

// Xcode reads its environment from launchd when it starts. One that was already open before the
// daemon's `launchctl setenv` builds without the cache until it is reopened: `start` says so once
// per such Xcode, and never when Xcode is closed or already has the variable.

// pgrep answers at once; start must not hang on it.
const PGREP_TIMEOUT = "5 seconds";

const ToldSchema = Schema.Struct({ pid: Schema.Number });

const toldPath = (paths: DevPaths) => join(paths.home, "xcode-restart-told.json");

// The pid of the running Xcode app, if any.
export const runningXcode = Effect.gen(function* () {
  const output = yield* outputIfSucceeds("pgrep", ["-x", "Xcode"], { timeout: PGREP_TIMEOUT });
  const pid = Number(output?.trim().split("\n")[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
});

export const RESTART_XCODE_LINE =
  "Xcode was opened before Warmbuild started: quit and reopen it once, so its builds use " +
  "the cache.";

// Whether to tell the user: this Xcode lacks the variable (or ps cannot tell) and was not named
// before.
export const shouldTell = (
  pid: number | undefined,
  hasVariable: boolean | undefined,
  toldPid: number | undefined,
) => pid !== undefined && hasVariable !== true && toldPid !== pid;

export interface XcodeApp {
  readonly pid: number;
  // Undefined when ps could not tell.
  readonly hasVariable: boolean | undefined;
}

// The running Xcode app and whether it has XCODE_XCCONFIG_FILE; undefined when it is closed.
export const xcodeApp = Effect.gen(function* () {
  const pid = yield* runningXcode;
  if (pid === undefined) return undefined;
  const app: XcodeApp = { pid, hasVariable: yield* xcconfigEnvOf(pid) };
  return app;
});

// The line to print, at most once per running Xcode; undefined when there is nothing to say.
export const xcodeRestartLine = Effect.fn("xcodeRestartLine")(function* (paths: DevPaths) {
  const pid = yield* runningXcode;
  if (pid === undefined) return undefined;
  const hasVariable = yield* xcconfigEnvOf(pid);
  const told = yield* readJsonIfPresent(toldPath(paths), ToldSchema);
  if (!shouldTell(pid, hasVariable, told?.pid)) return undefined;
  yield* writeAtomic(toldPath(paths), JSON.stringify({ pid })).pipe(Effect.orDie);
  return RESTART_XCODE_LINE;
});
