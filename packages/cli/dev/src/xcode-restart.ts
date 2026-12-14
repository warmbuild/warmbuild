import { join } from "node:path";
import { Effect, Schema } from "effect";
import type { DevPaths } from "./dev.ts";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";
import { xcconfigEnvOf } from "@warmbuild/xcode/local-builds";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";

const PGREP_TIMEOUT = "5 seconds";

const ToldSchema = Schema.Struct({ pid: Schema.Number });

const toldPath = (paths: DevPaths) => join(paths.home, "xcode-restart-told.json");

export const runningXcode = Effect.gen(function* () {
  const output = yield* outputIfSucceeds("pgrep", ["-x", "Xcode"], { timeout: PGREP_TIMEOUT });
  const pid = Number(output?.trim().split("\n")[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
});

export const RESTART_XCODE_LINE =
  "Xcode was opened before Warmbuild started: quit and reopen it once, so its builds use " +
  "the cache.";

export const shouldTell = (
  pid: number | undefined,
  hasVariable: boolean | undefined,
  toldPid: number | undefined,
) => pid !== undefined && hasVariable !== true && toldPid !== pid;

export interface XcodeApp {
  readonly pid: number;
  readonly hasVariable: boolean | undefined;
}

export const xcodeApp = Effect.gen(function* () {
  const pid = yield* runningXcode;
  if (pid === undefined) return undefined;
  const hasVariable = yield* xcconfigEnvOf(pid);
  const app: XcodeApp = { pid, hasVariable };
  return app;
});

export const xcodeRestartLine = Effect.fn("xcodeRestartLine")(function* (paths: DevPaths) {
  const pid = yield* runningXcode;
  if (pid === undefined) return undefined;
  const hasVariable = yield* xcconfigEnvOf(pid);
  const told = yield* readJsonIfPresent(toldPath(paths), ToldSchema);
  if (!shouldTell(pid, hasVariable, told?.pid)) return undefined;
  yield* writeAtomic(toldPath(paths), JSON.stringify({ pid })).pipe(Effect.orDie);
  return RESTART_XCODE_LINE;
});
