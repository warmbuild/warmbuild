export const COLD_MISSES_PER_HIT = 4;

export const DEFAULT_MS_PER_MISS = 200;

export interface BuildLookups {
  readonly hits: number;
  readonly misses: number;
}

// The dashboard asks the same in SQL (UsageStats.ts): `misses > 0 AND misses > 4 * hits`.
export const isColdBuild = (build: BuildLookups) =>
  build.misses > 0 && build.misses > COLD_MISSES_PER_HIT * build.hits;

export interface ColdBuildTotals {
  readonly durationMs: number;
  readonly misses: number;
}

export const msPerMiss = (cold: ColdBuildTotals) =>
  cold.misses > 0 ? cold.durationMs / cold.misses : DEFAULT_MS_PER_MISS;

export const timeSavedMs = (hits: number, missCostMs: number) => Math.round(hits * missCostMs);
