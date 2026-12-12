import {
  type BuildLookups,
  type ColdBuildTotals,
  isColdBuild,
  msPerMiss,
} from "@warmbuild/api/time-saved";
import { Array, Effect, Path, Schema } from "effect";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";

// The last cold builds on this machine, next to the local tier they filled: the price of a miss
// that the build's last line estimates with, measured the way the dashboard measures it for the
// whole account (time-saved.ts). The local tier's sweep only looks into its subdirectories.

export const COLD_BUILDS_FILE = "cold-builds.json";

// Enough builds to even out one odd build; few enough that a new Xcode or a grown project shows
// within a few cold builds.
export const COLD_BUILDS_KEPT = 20;

const ColdBuild = Schema.Struct({ durationMs: Schema.Number, misses: Schema.Number });
type ColdBuild = typeof ColdBuild.Type;
const ColdBuildsFile = Schema.Struct({ builds: Schema.Array(ColdBuild) });

export interface FinishedBuild extends BuildLookups {
  readonly durationMs: number;
}

// The kept builds with this one added when it was cold, the oldest dropped past the limit.
export const keepColdBuild = (
  kept: ReadonlyArray<ColdBuild>,
  build: FinishedBuild,
): ReadonlyArray<ColdBuild> => {
  if (!isColdBuild(build)) return kept;
  const added = [...kept, { durationMs: build.durationMs, misses: build.misses }];
  return added.slice(-COLD_BUILDS_KEPT);
};

export const coldTotals = (builds: ReadonlyArray<ColdBuild>): ColdBuildTotals => ({
  durationMs: Array.reduce(builds, 0, (sum, build) => sum + build.durationMs),
  misses: Array.reduce(builds, 0, (sum, build) => sum + build.misses),
});

const coldBuildsPath = (storeDir: string) =>
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    return paths.join(storeDir, COLD_BUILDS_FILE);
  });

const readColdBuilds = (storeDir: string) =>
  Effect.gen(function* () {
    const file = yield* readJsonIfPresent(yield* coldBuildsPath(storeDir), ColdBuildsFile);
    return file?.builds ?? [];
  });

// The price of one miss on this machine: the dashboard's default before its first cold build.
export const localMissCostMs = Effect.fn("localMissCostMs")(function* (storeDir: string) {
  return msPerMiss(coldTotals(yield* readColdBuilds(storeDir)));
});

// Keeps a finished build when it was cold. A write that fails only leaves the estimate on the
// builds kept before, so it is logged and the build goes on.
export const rememberColdBuild = Effect.fn("rememberColdBuild")(function* (
  storeDir: string,
  build: FinishedBuild,
) {
  if (!isColdBuild(build)) return;
  const kept = keepColdBuild(yield* readColdBuilds(storeDir), build);
  const path = yield* coldBuildsPath(storeDir);
  yield* writeAtomic(path, JSON.stringify({ builds: kept })).pipe(
    Effect.catch((error) =>
      Effect.logWarning(`warmbuild: could not write ${path}: ${error.message}`),
    ),
  );
});
