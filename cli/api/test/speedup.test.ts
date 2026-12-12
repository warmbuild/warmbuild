import { describe, expect, it } from "@effect/vitest";
import {
  changeText,
  clock,
  comparedText,
  savedText,
  speedupOf,
  type TimedJob,
} from "../src/speedup.ts";

const MINUTE = 60_000;

const run = (minutes: number, hits: number, overrides: Partial<TimedJob> = {}): TimedJob => ({
  workflow: "CI",
  job: "build",
  wallMs: minutes * MINUTE,
  cacheHits: hits,
  cacheMisses: 500 - hits,
  ...overrides,
});

describe("speedupOf", () => {
  it("compares a warm run with the median of the cold runs of the same job", () => {
    const earlier = [run(4, 400), run(8, 0), run(7, 0), run(9, 0), run(2, 0, { job: "lint" })];
    expect(speedupOf(run(3.5, 450), earlier)).toEqual({
      kind: "compared",
      beforeMs: 8 * MINUTE,
      afterMs: 3.5 * MINUTE,
      baselineJobs: 3,
    });
  });

  it("counts the run that filled the cache, and needs no more than one", () => {
    expect(speedupOf(run(3, 450), [run(8, 0)])).toMatchObject({
      kind: "compared",
      baselineJobs: 1,
    });
  });

  it("says when there is no cold run to compare with", () => {
    expect(speedupOf(run(3, 450), [run(4, 400)])).toEqual({
      kind: "no-baseline",
      afterMs: 3 * MINUTE,
    });
  });

  it("calls a run without hits a cold run, and ignores jobs that built nothing", () => {
    expect(speedupOf(run(8, 0), [])).toEqual({ kind: "cold", wallMs: 8 * MINUTE });
    const tests = { ...run(5, 0), cacheMisses: 0 };
    expect(speedupOf(tests, [run(8, 0)])).toBeNull();
    expect(speedupOf(run(3, 450), [tests])).toMatchObject({ kind: "no-baseline" });
  });
});

describe("the figure", () => {
  it("reads like a clock", () => {
    expect(clock(221_000)).toBe("3:41");
    expect(clock(59_600)).toBe("1:00");
    expect(clock(3_729_000)).toBe("1:02:09");
  });

  it("says faster, about as fast, or slower", () => {
    expect(changeText(478_000, 221_000)).toBe("2.2× faster");
    expect(changeText(478_000, 470_000)).toBe("about as fast");
    expect(changeText(400_000, 460_000)).toBe("15% slower");
  });

  it("puts before, after and the change in one line, and signs the time saved", () => {
    const compared = {
      kind: "compared",
      beforeMs: 478_000,
      afterMs: 221_000,
      baselineJobs: 2,
    } as const;
    expect(comparedText(compared)).toBe("7:58 → 3:41, 2.2× faster");
    expect(savedText(compared)).toBe("−4:17");
    expect(savedText({ ...compared, afterMs: 490_000 })).toBe("+0:12");
  });
});
