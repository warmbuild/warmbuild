import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import type { TestResult } from "@warmbuild/api";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

export class TestResultStoreError extends Schema.TaggedError<TestResultStoreError>()(
  "TestResultStoreError",
  { cause: Schema.Defect() },
) {}

export const TEST_RESULT_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;

const toStoreError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError((cause) => new TestResultStoreError({ cause })));

const Row = Schema.Struct({
  key: Schema.String,
  target: Schema.String,
  run_id: Schema.String,
  run_attempt: Schema.Number,
  sha: Schema.String,
  ref: Schema.String,
  tests: Schema.Number,
  duration_ms: Schema.Number,
  created_at: Schema.Number,
});

type ResultRow = typeof Row.Type;
type PassedTarget = NonNullable<CiReport["testCache"]>["targets"][number];

const toTestResult = (row: ResultRow): TestResult => ({
  key: row.key,
  target: row.target,
  runId: row.run_id,
  runAttempt: row.run_attempt,
  sha: row.sha,
  ref: row.ref,
  at: row.created_at,
  tests: row.tests,
  durationMs: row.duration_ms,
});

// Rows come newest first: the first row of a key is its newest pass.
const newestPerKey = (rows: ReadonlyArray<ResultRow>): ReadonlyArray<TestResult> => {
  const newest = new Map<string, TestResult>();
  for (const row of rows) {
    if (!newest.has(row.key)) newest.set(row.key, toTestResult(row));
  }
  return [...newest.values()];
};

export interface Recorder {
  readonly tenantId: string;
  readonly repository: string;
  readonly ref: string;
  readonly trusted: boolean;
}

export class TestResults extends Context.Service<
  TestResults,
  {
    readonly record: (
      by: Recorder,
      report: CiReport,
    ) => Effect.Effect<number, TestResultStoreError>;
    // The newest usable pass per key: trusted ones, and for a job that is not trusted itself also
    // the ones recorded on its `ref`. A trusted job never takes an untrusted pass: jobs such as
    // pull_request_target run a pull request's code under the default branch's ref.
    readonly lookup: (
      by: {
        readonly tenantId: string;
        readonly repository: string;
        readonly ref: string;
        readonly trusted: boolean;
      },
      keys: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<TestResult>, TestResultStoreError>;
    readonly prune: (now: number) => Effect.Effect<void, TestResultStoreError>;
  }
>()("warmbuild/TestResults") {
  static readonly layer = Layer.effect(
    TestResults,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const find = SqlSchema.findAll({
        Request: Schema.Struct({
          tenantId: Schema.String,
          repository: Schema.String,
          ref: Schema.String,
          trusted: Schema.Boolean,
          keys: Schema.Array(Schema.String),
        }),
        Result: Row,
        execute: (r) =>
          sql`SELECT key, target, run_id, run_attempt, sha, ref, tests, duration_ms, created_at
              FROM test_results
              WHERE tenant_id = ${r.tenantId} AND repository = ${r.repository}
                AND ${sql.in("key", r.keys)}
                AND (trusted = 1 OR (${r.trusted ? 1 : 0} = 0 AND ref = ${r.ref}))
              ORDER BY created_at DESC`,
      });
      const recordPass = Effect.fnUntraced(function* (
        by: Recorder,
        report: CiReport,
        target: PassedTarget,
      ) {
        const { job } = report;
        const trusted = by.trusted ? 1 : 0;
        const durationMs = Math.round(target.durationMs);
        yield* sql`INSERT INTO test_results (tenant_id, repository, key, ref, trusted, target,
                run_id, run_attempt, sha, tests, duration_ms, created_at)
            VALUES (${by.tenantId}, ${by.repository}, ${target.key}, ${by.ref}, ${trusted},
                ${target.target}, ${job.runId}, ${job.runAttempt}, ${job.sha}, ${target.tests},
                ${durationMs}, ${Date.now()})
            ON CONFLICT (tenant_id, repository, key, ref) DO UPDATE SET
              trusted = MAX(trusted, excluded.trusted), target = excluded.target,
              run_id = excluded.run_id, run_attempt = excluded.run_attempt, sha = excluded.sha,
              tests = excluded.tests, duration_ms = excluded.duration_ms,
              created_at = excluded.created_at`;
      }, toStoreError);
      const record = Effect.fnUntraced(function* (by: Recorder, report: CiReport) {
        const targets = report.testCache?.targets ?? [];
        const passed = targets.filter((target) => target.status === "passed");
        for (const target of passed) {
          yield* recordPass(by, report, target);
        }
        return passed.length;
      });
      const prune = Effect.fnUntraced(function* (now: number) {
        const before = now - TEST_RESULT_RETENTION_DAYS * DAY_MS;
        yield* sql`DELETE FROM test_results WHERE created_at < ${before}`;
      }, toStoreError);
      return {
        record,
        lookup: (by, keys) =>
          keys.length === 0
            ? Effect.succeed([])
            : toStoreError(find({ ...by, keys: [...new Set(keys)] })).pipe(
                Effect.map(newestPerKey),
              ),
        prune,
      };
    }),
  );
}
