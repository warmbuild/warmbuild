import { Effect } from "effect";
import { launchctl } from "../launch-agent.ts";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";

export const XCCONFIG_VARIABLE = "XCODE_XCCONFIG_FILE";

const GETENV_TIMEOUT = "30 seconds";

export const launchdXcconfig = Effect.gen(function* () {
  const output = yield* outputIfSucceeds("/bin/launchctl", ["getenv", XCCONFIG_VARIABLE], {
    timeout: GETENV_TIMEOUT,
  });
  const value = output?.trim();
  return value ? value : undefined;
});

export type LaunchdOutcome = "kept" | "set" | "failed";

export const keepXcconfigInLaunchd = Effect.fn("keepXcconfigInLaunchd")(function* (
  xcconfig: string,
) {
  const current = yield* launchdXcconfig;
  if (current === xcconfig) return "kept" satisfies LaunchdOutcome;
  const code = yield* launchctl(["setenv", XCCONFIG_VARIABLE, xcconfig]);
  const outcome: LaunchdOutcome = code === 0 ? "set" : "failed";
  return outcome;
});

export const launchdOutcomeLine = (outcome: LaunchdOutcome, xcconfig: string) => {
  if (outcome === "set") return `warmbuild: launchd gives apps ${XCCONFIG_VARIABLE}=${xcconfig}`;
  if (outcome === "failed") {
    return `warmbuild: launchctl setenv ${XCCONFIG_VARIABLE} failed; trying again in a minute`;
  }
  return undefined;
};
