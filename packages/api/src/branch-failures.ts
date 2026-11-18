import { Array as Arr, pipe, Schema } from "effect";
import type { CiReport, TestCase } from "./CiReport.ts";

// Tests that failed on the default branch lately. A red pull request's job summary names which of
// its failures were already red there, so nobody looks for the cause in the change.

// A job names at most 60 tests (TestSummary.ts) and most of them pass; a default branch with more
// distinct recent failures than this has bigger problems than attribution.
export const MAX_BRANCH_FAILURES = 300;

// The newest default-branch job in which one test failed at least once.
export const BranchFailure = Schema.Struct({
  // target/class/method, as in TestCase.
  id: Schema.String,
  runId: Schema.String,
  runAttempt: Schema.Number,
  sha: Schema.String,
  // When the job's report was stored.
  at: Schema.Number,
  // It failed and then passed on a retry in that job.
  passedOnRetry: Schema.Boolean,
});
export type BranchFailure = typeof BranchFailure.Type;

export const BranchFailures = Schema.Struct({
  // The default branch the failures are from; null when it is not known.
  branch: Schema.NullOr(Schema.String),
  failures: Schema.Array(BranchFailure),
});
export type BranchFailures = typeof BranchFailures.Type;

interface StoredRow {
  readonly createdAt: number;
  readonly report: CiReport;
}

const failedAtLeastOnce = (testCase: TestCase) =>
  testCase.failures > 0 || testCase.result === "Failed";

const failureOf = (row: StoredRow, testCase: TestCase): BranchFailure => ({
  id: testCase.id,
  runId: row.report.job.runId,
  runAttempt: row.report.job.runAttempt,
  sha: row.report.job.sha,
  at: row.createdAt,
  passedOnRetry: testCase.result === "Passed",
});

const failuresIn = (row: StoredRow): Array<BranchFailure> =>
  pipe(
    row.report.tests.flatMap((run) => run.cases),
    Arr.filter(failedAtLeastOnce),
    Arr.map((testCase) => failureOf(row, testCase)),
  );

// The newest failure of each test, from `rows` of the default branch, newest first.
export const branchFailures = (
  rows: ReadonlyArray<StoredRow>,
  limit = MAX_BRANCH_FAILURES,
): Array<BranchFailure> =>
  pipe(
    rows.flatMap(failuresIn),
    Arr.dedupeWith((a, b) => a.id === b.id),
    Arr.take(limit),
  );
