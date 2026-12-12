import { describe, expect, it } from "@effect/vitest";
import type { CiReport, TestCase } from "../src/ci-report/ci-report.ts";
import { testStats } from "../src/test-stats.ts";

const job = (createdAt: number, pr: number | null, cases: Array<TestCase>) => ({
  createdAt,
  report: {
    job: { pr },
    tests: [{ cases }],
  } as unknown as CiReport,
});
const c = (id: string, ms: number, runs = 1, failures = 0): TestCase => ({
  id,
  ms,
  runs,
  failures,
  result: failures >= runs ? "Failed" : "Passed",
});

describe("test stats", () => {
  const rows = [
    job(3, 12, [c("A/Slow/testA()", 9000), c("A/Flaky/testB()", 10, 2, 1)]),
    job(1, null, [c("A/Slow/testA()", 7000), c("A/Broken/testC()", 5, 1, 1)]),
    job(2, null, [
      c("A/Slow/testA()", 8000),
      c("A/Fast/testD()", 3000),
      c("A/Broken/testC()", 5, 1, 1),
    ]),
  ];

  it("ranks the slowest tests by their median over the jobs that recorded them", () => {
    const slow = testStats(rows, "slow", 2);
    expect(slow.map((t) => [t.id, t.jobs, t.medianMs, t.maxMs])).toEqual([
      ["A/Slow/testA()", 3, 8000, 9000],
      ["A/Fast/testD()", 1, 3000, 3000],
    ]);
  });

  it("counts flaky and failing jobs separately, with the newest job's result and pull request", () => {
    expect(testStats(rows, "flaky", 10)).toEqual([
      expect.objectContaining({
        id: "A/Flaky/testB()",
        flakyJobs: 1,
        failedJobs: 0,
        lastPr: 12,
        lastAt: 3,
      }),
    ]);
    expect(testStats(rows, "failing", 10)).toEqual([
      expect.objectContaining({
        id: "A/Broken/testC()",
        failedJobs: 2,
        runs: 2,
        failures: 2,
        lastResult: "Failed",
        lastAt: 2,
        lastPr: null,
      }),
    ]);
  });

  it("calls a test flaky when it failed in some jobs and passed in others, as the dashboard does", () => {
    const mixed = [...rows, job(4, 13, [c("A/Broken/testC()", 5)])];
    expect(
      testStats(mixed, "flaky", 10).map((t) => [t.id, t.flakyJobs, t.failedJobs, t.jobs]),
    ).toEqual([
      ["A/Broken/testC()", 0, 2, 3],
      ["A/Flaky/testB()", 1, 0, 1],
    ]);
    expect(testStats(mixed, "failing", 10).map((t) => t.id)).toEqual(["A/Broken/testC()"]);
  });
});
