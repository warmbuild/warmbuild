import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_MS_PER_MISS, isColdBuild, msPerMiss, timeSavedMs } from "../src/time-saved.ts";

describe("the time-saved estimate", () => {
  it("calls a build cold when it has misses and more than four per hit", () => {
    expect(isColdBuild({ hits: 0, misses: 1 })).toBe(true);
    expect(isColdBuild({ hits: 10, misses: 41 })).toBe(true);
    expect(isColdBuild({ hits: 10, misses: 40 })).toBe(false);
    expect(isColdBuild({ hits: 0, misses: 0 })).toBe(false);
  });

  it("prices a miss with the cold builds, else with the default", () => {
    expect(msPerMiss({ durationMs: 60_000, misses: 300 })).toBe(200);
    expect(msPerMiss({ durationMs: 90_000, misses: 300 })).toBe(300);
    expect(msPerMiss({ durationMs: 0, misses: 0 })).toBe(DEFAULT_MS_PER_MISS);
  });

  it("multiplies the hits by the price of a miss", () => {
    expect(timeSavedMs(1_840, 130.4)).toBe(239_936);
    expect(timeSavedMs(0, 300)).toBe(0);
  });
});
