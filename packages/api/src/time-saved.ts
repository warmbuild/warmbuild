// The time the cache saved, as the dashboard and the CLI estimate it: every hit is a compile task
// that did not run, and one costs about what a miss costs in a cold build. A cold build spends
// nearly all its time compiling, so its duration over its misses is the price of one task.

// A cold build has more than this many misses per hit: almost nothing came from the cache, so its
// duration is almost all compile time.
export const COLD_MISSES_PER_HIT = 4;

// The price of a miss before any cold build was seen: a typical Swift or Clang compile task.
export const DEFAULT_MS_PER_MISS = 200;

export interface BuildLookups {
  readonly hits: number;
  readonly misses: number;
}

// The dashboard asks the same in SQL (UsageStats.ts): `misses > 0 AND misses > 4 * hits`.
export const isColdBuild = (build: BuildLookups) =>
  build.misses > 0 && build.misses > COLD_MISSES_PER_HIT * build.hits;

// The cold builds' durations and misses, each added up.
export interface ColdBuildTotals {
  readonly durationMs: number;
  readonly misses: number;
}

export const msPerMiss = (cold: ColdBuildTotals) =>
  cold.misses > 0 ? cold.durationMs / cold.misses : DEFAULT_MS_PER_MISS;

export const timeSavedMs = (hits: number, missCostMs: number) => Math.round(hits * missCostMs);
