import { describe, expect, it } from "@effect/vitest";
import { COLD_BUILDS_KEPT, coldTotals, keepColdBuild } from "../src/cold-builds.ts";
import { estimatedSavedMs, formatSavedDuration, savedLine } from "@warmbuild/core/saved-line";

const MINUS = "−";

describe("savedLine", () => {
  it("counts with thousands separators and marks the saved time as an estimate", () => {
    const line = savedLine({ hits: 1_840, misses: 31, estimatedSavedMs: 240_000 });
    expect(line).toBe(
      `1,840 of 1,871 compile tasks from the cache, about ${MINUS}4 min (estimate)`,
    );
  });

  it("claims no time without hits", () => {
    const savedMs = estimatedSavedMs(0, 200);
    expect(savedMs).toBeNull();
    expect(savedLine({ hits: 0, misses: 1_200, estimatedSavedMs: savedMs })).toBe(
      "0 of 1,200 compile tasks from the cache",
    );
  });

  it("leaves out a saving under half a second", () => {
    expect(savedLine({ hits: 1, misses: 0, estimatedSavedMs: 200 })).toBe(
      "1 of 1 compile task from the cache",
    );
  });

  it("says nothing for a build that asked the cache nothing", () => {
    expect(savedLine({ hits: 0, misses: 0, estimatedSavedMs: null })).toBeUndefined();
  });
});

describe("formatSavedDuration", () => {
  it.each([
    [400, undefined],
    [40_000, "40 s"],
    [59_400, "59 s"],
    [59_600, "1 min"],
    [240_000, "4 min"],
    [3_570_000, "1 h"],
    [7_500_000, "2 h 5 min"],
  ])("%i ms reads %s", (ms, text) => {
    expect(formatSavedDuration(ms)).toBe(text);
  });
});

describe("the cold builds kept", () => {
  it("keeps only cold builds, the newest ones", () => {
    const cold = { hits: 0, misses: 100, durationMs: 30_000 };
    const warm = { hits: 90, misses: 10, durationMs: 5_000 };
    expect(keepColdBuild([], warm)).toEqual([]);
    const full = Array.from({ length: COLD_BUILDS_KEPT }, () => ({ durationMs: 1, misses: 1 }));
    const kept = keepColdBuild(full, cold);
    expect(kept).toHaveLength(COLD_BUILDS_KEPT);
    expect(kept.at(-1)).toEqual({ durationMs: 30_000, misses: 100 });
  });

  it("adds up their durations and misses", () => {
    const builds = [
      { durationMs: 30_000, misses: 100 },
      { durationMs: 10_000, misses: 100 },
    ];
    expect(coldTotals(builds)).toEqual({ durationMs: 40_000, misses: 200 });
  });
});
