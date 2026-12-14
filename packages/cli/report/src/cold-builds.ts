import {
  type BuildLookups,
  type ColdBuildTotals,
  isColdBuild,
  msPerMiss,
} from "@warmbuild/api/time-saved";
import { Array, Effect, Path, Schema } from "effect";
import { readJsonIfPresent, writeAtomic } from "@warmbuild/core/files";

export const COLD_BUILDS_FILE = "cold-builds.json";

export const COLD_BUILDS_KEPT = 20;

const ColdBuild = Schema.Struct({ durationMs: Schema.Number, misses: Schema.Number });
type ColdBuild = typeof ColdBuild.Type;
const ColdBuildsFile = Schema.Struct({ builds: Schema.Array(ColdBuild) });

export interface FinishedBuild extends BuildLookups {
  readonly durationMs: number;
}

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
    const path = yield* coldBuildsPath(storeDir);
    const file = yield* readJsonIfPresent(path, ColdBuildsFile);
    return file?.builds ?? [];
  });

export const localMissCostMs = Effect.fn("localMissCostMs")(function* (storeDir: string) {
  const builds = yield* readColdBuilds(storeDir);
  return msPerMiss(coldTotals(builds));
});

export const rememberColdBuild = Effect.fn("rememberColdBuild")(function* (
  storeDir: string,
  build: FinishedBuild,
) {
  if (!isColdBuild(build)) return;
  const known = yield* readColdBuilds(storeDir);
  const kept = keepColdBuild(known, build);
  const path = yield* coldBuildsPath(storeDir);
  yield* writeAtomic(path, JSON.stringify({ builds: kept })).pipe(
    Effect.catch((error) =>
      Effect.logWarning(`warmbuild: could not write ${path}: ${error.message}`),
    ),
  );
});
