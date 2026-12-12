import { Effect } from "effect";
import { launchctl } from "./dev.ts";
import { outputIfSucceeds } from "@warmbuild/core/run-command";

// The Xcode app reads XCODE_XCCONFIG_FILE from launchd when it opens; the daemon puts it there
// with `launchctl setenv`. On a busy Mac that call can time out, and nothing else sets it, so the
// Xcode app then builds without the cache while xcodebuild in a shell (with its own export) uses
// it. The daemon checks it every minute and sets it again when it is missing or points elsewhere.

export const XCCONFIG_VARIABLE = "XCODE_XCCONFIG_FILE";

// launchctl answers at once; on a busy Mac it may take seconds, and the daemon asks again later.
const GETENV_TIMEOUT = "30 seconds";

// What launchd gives apps now; undefined when it has no value or launchctl could not tell.
export const launchdXcconfig = Effect.gen(function* () {
  const output = yield* outputIfSucceeds("/bin/launchctl", ["getenv", XCCONFIG_VARIABLE], {
    timeout: GETENV_TIMEOUT,
  });
  const value = output?.trim();
  return value ? value : undefined;
});

export type LaunchdOutcome = "kept" | "set" | "failed";

// Sets the variable in launchd unless it already points at `xcconfig`.
export const keepXcconfigInLaunchd = Effect.fn("keepXcconfigInLaunchd")(function* (
  xcconfig: string,
) {
  if ((yield* launchdXcconfig) === xcconfig) return "kept" satisfies LaunchdOutcome;
  const code = yield* launchctl(["setenv", XCCONFIG_VARIABLE, xcconfig]);
  const outcome: LaunchdOutcome = code === 0 ? "set" : "failed";
  return outcome;
});

// The daemon's log line for an outcome; undefined when nothing changed.
export const launchdOutcomeLine = (outcome: LaunchdOutcome, xcconfig: string) => {
  if (outcome === "set") return `warmbuild: launchd gives apps ${XCCONFIG_VARIABLE}=${xcconfig}`;
  if (outcome === "failed") {
    return `warmbuild: launchctl setenv ${XCCONFIG_VARIABLE} failed; trying again in a minute`;
  }
  return undefined;
};
