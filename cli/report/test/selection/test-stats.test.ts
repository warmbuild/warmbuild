import { describe, expect, it } from "@effect/vitest";
import { formatTestStats } from "@warmbuild/selection/test-stats";

describe("tests --slow / --flaky / --failing", () => {
  const stat = {
    id: "AppTests/CartTests/testAdd()",
    jobs: 4,
    runs: 5,
    failures: 1,
    flakyJobs: 1,
    failedJobs: 0,
    medianMs: 12_300,
    maxMs: 20_000,
    lastAt: 1,
    lastResult: "Passed",
    lastPr: 42,
  };
  it("prints one line per test", () => {
    expect(formatTestStats("o/r", "slow", [stat])).toEqual([
      "o/r: slowest tests (median of the jobs that recorded them)",
      "",
      "AppTests/CartTests/testAdd()  12 s (max 20 s)  4 jobs",
    ]);
    expect(formatTestStats("o/r", "flaky", [stat])[2]).toBe(
      "AppTests/CartTests/testAdd()  retried in 1, failed in 0 of 4 jobs  last passed in PR #42",
    );
    expect(formatTestStats("o/r", "failing", [])).toEqual([
      "o/r: no failing tests in the recent CI reports",
    ]);
  });
});
