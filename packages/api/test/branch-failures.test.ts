import { describe, expect, it } from "@effect/vitest";
import { branchFailures } from "../src/branch-failures.ts";
import type { CiReport, TestCase } from "../src/ci-report/ci-report.ts";

const job = (createdAt: number, runId: string, cases: Array<TestCase>) => ({
  createdAt,
  report: {
    job: { runId, runAttempt: 1, sha: `sha${runId}` },
    tests: [{ cases }],
  } as unknown as CiReport,
});

const testCase = (id: string, runs: number, failures: number): TestCase => ({
  id,
  ms: 10,
  runs,
  failures,
  result: failures >= runs ? "Failed" : "Passed",
});

describe("branch failures", () => {
  const rows = [
    job(3, "30", [testCase("A/Cart/testAdd", 1, 1), testCase("A/Slow/testSlow", 1, 0)]),
    job(2, "20", [testCase("A/Cart/testAdd", 1, 1), testCase("A/Layout/testGrid", 2, 1)]),
  ];

  it("keeps each test's newest failure, and says when it passed on a retry", () => {
    expect(branchFailures(rows)).toEqual([
      {
        id: "A/Cart/testAdd",
        runId: "30",
        runAttempt: 1,
        sha: "sha30",
        at: 3,
        passedOnRetry: false,
      },
      {
        id: "A/Layout/testGrid",
        runId: "20",
        runAttempt: 1,
        sha: "sha20",
        at: 2,
        passedOnRetry: true,
      },
    ]);
  });

  it("stops at the limit", () => {
    expect(branchFailures(rows, 1).map((failure) => failure.id)).toEqual(["A/Cart/testAdd"]);
  });
});
