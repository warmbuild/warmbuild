import type { CiReport } from "@warmbuild/api/ci-report";
import type { TestResult } from "@warmbuild/api";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

export class TestResultStoreError extends Schema.TaggedError<TestResultStoreError>()(
  "TestResultStoreError",
  { cause: Schema.Defect() },
) {}

export const TEST_RESULT_RETENTION_DAYS = 30;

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

export interface Recorder {
  readonly tenantId: string;
  readonly repository: string;
  readonly ref: string;
  // The job may write the cache (a default-branch push, per the tenant's rules).
  readonly trusted: boolean;
}

// Passed test targets of a CI report, by key, in D1: written when the cache API stores the report.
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
      const wrap = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.mapError((cause) => new TestResultStoreError({ cause })));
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
          sql`SELECT key, target, run_id, run_attempt, sha, ref, tests, duration_ms, created_at FROM test_results
              WHERE tenant_id = ${r.tenantId} AND repository = ${r.repository} AND ${sql.in("key", r.keys)}
                AND (trusted = 1 OR (${r.trusted ? 1 : 0} = 0 AND ref = ${r.ref}))
              ORDER BY created_at DESC`,
      });
      return {
        record: (by, report) =>
          Effect.gen(function* () {
            const passed = (report.testCache?.targets ?? []).filter((t) => t.status === "passed");
            for (const t of passed) {
              yield* wrap(
                sql`INSERT INTO test_results (tenant_id, repository, key, ref, trusted, target, run_id, run_attempt, sha, tests, duration_ms, created_at)
                    VALUES (${by.tenantId}, ${by.repository}, ${t.key}, ${by.ref}, ${by.trusted ? 1 : 0}, ${t.target}, ${report.job.runId},
                            ${report.job.runAttempt}, ${report.job.sha}, ${t.tests}, ${Math.round(t.durationMs)}, ${Date.now()})
                    ON CONFLICT (tenant_id, repository, key, ref) DO UPDATE SET
                      trusted = MAX(trusted, excluded.trusted), target = excluded.target, run_id = excluded.run_id,
                      run_attempt = excluded.run_attempt, sha = excluded.sha, tests = excluded.tests,
                      duration_ms = excluded.duration_ms, created_at = excluded.created_at`,
              );
            }
            return passed.length;
          }),
        lookup: (by, keys) =>
          keys.length === 0
            ? Effect.succeed([])
            : wrap(find({ ...by, keys: [...new Set(keys)] })).pipe(
                Effect.map((rows) => {
                  const newest = new Map<string, TestResult>();
                  for (const r of rows) {
                    if (newest.has(r.key)) continue;
                    newest.set(r.key, {
                      key: r.key,
                      target: r.target,
                      runId: r.run_id,
                      runAttempt: r.run_attempt,
                      sha: r.sha,
                      ref: r.ref,
                      at: r.created_at,
                      tests: r.tests,
                      durationMs: r.duration_ms,
                    });
                  }
                  return [...newest.values()];
                }),
              ),
        prune: (now) =>
          wrap(
            sql`DELETE FROM test_results WHERE created_at < ${now - TEST_RESULT_RETENTION_DAYS * 86_400_000}`.pipe(
              Effect.asVoid,
            ),
          ),
      };
    }),
  );
}
