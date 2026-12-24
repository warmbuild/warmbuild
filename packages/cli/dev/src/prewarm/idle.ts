import { cpus, loadavg } from "node:os";
import { Effect } from "effect";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";
import { compilersRunning, runningXcodebuilds } from "@warmbuild/xcode/local-builds";

// Half the cores busy over five minutes: a prewarm build would slow whatever runs, and be slow.
export const MAX_LOAD_PER_CORE = 0.5;
const FIVE_MINUTE_AVERAGE = 1;
const PMSET_TIMEOUT = "5 seconds";
const ON_BATTERY = "Now drawing from 'Battery Power'";

export interface IdleFacts {
  readonly loadPerCore: number;
  readonly onBattery: boolean;
  readonly xcodebuilds: number;
  readonly compiling: boolean;
  // Lookups reached the cache server lately: a build from the Xcode app or a script is running.
  readonly cacheBusy: boolean;
}

export const busyReason = (facts: IdleFacts): string | undefined => {
  if (facts.onBattery) return "on battery";
  if (facts.xcodebuilds > 0) return `${facts.xcodebuilds} xcodebuild running`;
  if (facts.cacheBusy) return "a build is using the cache";
  if (facts.compiling) return "a compiler is running";
  if (facts.loadPerCore >= MAX_LOAD_PER_CORE) {
    return `load ${facts.loadPerCore.toFixed(2)} per core (prewarms below ${MAX_LOAD_PER_CORE})`;
  }
  return undefined;
};

export const loadPerCore = Effect.sync(() => {
  const average = loadavg()[FIVE_MINUTE_AVERAGE] ?? 0;
  return average / Math.max(1, cpus().length);
});

// Without pmset (not a Mac) or a battery, the machine counts as on mains power.
export const onBattery = Effect.gen(function* () {
  const output = yield* outputIfSucceeds("pmset", ["-g", "batt"], { timeout: PMSET_TIMEOUT });
  return output !== undefined && output.includes(ON_BATTERY);
});

export const xcodebuildCount = Effect.map(runningXcodebuilds, (builds) => builds.length);

export const readIdleFacts = (cacheBusy: boolean) =>
  Effect.gen(function* () {
    const facts: IdleFacts = {
      loadPerCore: yield* loadPerCore,
      onBattery: yield* onBattery,
      xcodebuilds: yield* xcodebuildCount,
      compiling: yield* compilersRunning,
      cacheBusy,
    };
    return facts;
  });
