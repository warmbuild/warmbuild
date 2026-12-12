import { Array as Arr, pipe, Schema } from "effect";
import type { CiReport, TestCase } from "./ci-report/ci-report.ts";

export const MAX_BRANCH_FAILURES = 300;

export const BranchFailure = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  runAttempt: Schema.Number,
  sha: Schema.String,
  at: Schema.Number,
  passedOnRetry: Schema.Boolean,
});
export type BranchFailure = typeof BranchFailure.Type;

export const BranchFailures = Schema.Struct({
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

export const branchFailures = (
  rows: ReadonlyArray<StoredRow>,
  limit = MAX_BRANCH_FAILURES,
): Array<BranchFailure> =>
  pipe(
    rows.flatMap(failuresIn),
    Arr.dedupeWith((a, b) => a.id === b.id),
    Arr.take(limit),
  );
