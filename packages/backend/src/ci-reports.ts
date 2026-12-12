import { CiReport } from "@warmbuild/api/ci-report";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

export class CiReportStoreError extends Schema.TaggedError<CiReportStoreError>()(
  "CiReportStoreError",
  { cause: Schema.Defect() },
) {}

export interface StoredReport {
  readonly id: number;
  readonly repository: string;
  readonly createdAt: number;
  readonly report: CiReport;
}

export interface RepositorySummary {
  readonly repository: string;
  readonly reports: number;
  readonly lastAt: number;
}

const ReportRow = Schema.Struct({
  id: Schema.Number,
  repository: Schema.String,
  created_at: Schema.Number,
  data: Schema.fromJsonString(CiReport),
});
const RepoRow = Schema.Struct({
  repository: Schema.String,
  reports: Schema.Number,
  last_at: Schema.Number,
});

export const RETENTION_DAYS = 90;

// CI reports per tenant and repository in D1: written by the cache API, read by the dashboard.
export class CiReports extends Context.Service<
  CiReports,
  {
    readonly save: (row: {
      readonly tenantId: string;
      readonly repository: string;
      readonly ref: string;
      readonly build: string;
      readonly report: CiReport;
    }) => Effect.Effect<void, CiReportStoreError>;
    readonly repositories: (
      tenantId: string,
    ) => Effect.Effect<ReadonlyArray<RepositorySummary>, CiReportStoreError>;
    // Newest first.
    readonly recent: (
      tenantId: string,
      repository: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<StoredReport>, CiReportStoreError>;
    // Newest first, only the jobs that ran on `ref` (refs/heads/main).
    readonly recentOnRef: (
      tenantId: string,
      repository: string,
      ref: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<StoredReport>, CiReportStoreError>;
    readonly get: (
      tenantId: string,
      id: number,
    ) => Effect.Effect<StoredReport | null, CiReportStoreError>;
    readonly prune: (now: number) => Effect.Effect<void, CiReportStoreError>;
  }
>()("warmbuild/CiReports") {
  static readonly layer = Layer.effect(
    CiReports,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const wrap = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.mapError((cause) => new CiReportStoreError({ cause })));
      const encode = Schema.encodeSync(Schema.fromJsonString(CiReport));
      const findRecent = SqlSchema.findAll({
        Request: Schema.Struct({
          tenantId: Schema.String,
          repository: Schema.String,
          limit: Schema.Number,
        }),
        Result: ReportRow,
        execute: (r) =>
          sql`SELECT id, repository, created_at, data FROM ci_reports WHERE tenant_id = ${r.tenantId} AND repository = ${r.repository} ORDER BY created_at DESC LIMIT ${r.limit}`,
      });
      const findRecentOnRef = SqlSchema.findAll({
        Request: Schema.Struct({
          tenantId: Schema.String,
          repository: Schema.String,
          ref: Schema.String,
          limit: Schema.Number,
        }),
        Result: ReportRow,
        execute: (r) =>
          sql`SELECT id, repository, created_at, data FROM ci_reports
              WHERE tenant_id = ${r.tenantId} AND repository = ${r.repository} AND ref = ${r.ref}
              ORDER BY created_at DESC LIMIT ${r.limit}`,
      });
      const toStored = (r: typeof ReportRow.Type): StoredReport => ({
        id: r.id,
        repository: r.repository,
        createdAt: r.created_at,
        report: r.data,
      });
      const findOne = SqlSchema.findAll({
        Request: Schema.Struct({ tenantId: Schema.String, id: Schema.Number }),
        Result: ReportRow,
        execute: (r) =>
          sql`SELECT id, repository, created_at, data FROM ci_reports WHERE tenant_id = ${r.tenantId} AND id = ${r.id}`,
      });
      const findRepos = SqlSchema.findAll({
        Request: Schema.String,
        Result: RepoRow,
        execute: (tenantId) =>
          sql`SELECT repository, COUNT(*) AS reports, MAX(created_at) AS last_at FROM ci_reports WHERE tenant_id = ${tenantId} GROUP BY repository ORDER BY last_at DESC`,
      });
      return {
        save: (row) =>
          wrap(
            sql`INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, started_at, wall_ms, data, created_at)
                VALUES (${row.tenantId}, ${row.repository}, ${row.ref}, ${row.build}, ${row.report.job.job}, ${row.report.job.sha},
                        ${row.report.job.event}, ${row.report.job.pr}, ${row.report.startedAt}, ${row.report.finishedAt - row.report.startedAt},
                        ${encode(row.report)}, ${Date.now()})
                ON CONFLICT (tenant_id, build, job, started_at) DO UPDATE SET data = excluded.data, wall_ms = excluded.wall_ms`.pipe(
              Effect.asVoid,
            ),
          ),
        repositories: (tenantId) =>
          wrap(findRepos(tenantId)).pipe(
            Effect.map((rows) =>
              rows.map((r) => ({
                repository: r.repository,
                reports: r.reports,
                lastAt: r.last_at,
              })),
            ),
          ),
        recent: (tenantId, repository, limit) =>
          wrap(findRecent({ tenantId, repository, limit })).pipe(
            Effect.map((rows) =>
              rows.map((r) => ({
                id: r.id,
                repository: r.repository,
                createdAt: r.created_at,
                report: r.data,
              })),
            ),
          ),
        recentOnRef: (tenantId, repository, ref, limit) =>
          wrap(findRecentOnRef({ tenantId, repository, ref, limit })).pipe(
            Effect.map((rows) => rows.map(toStored)),
          ),
        get: (tenantId, id) =>
          wrap(findOne({ tenantId, id })).pipe(
            Effect.map(([r]) =>
              r
                ? { id: r.id, repository: r.repository, createdAt: r.created_at, report: r.data }
                : null,
            ),
          ),
        prune: (now) =>
          wrap(
            sql`DELETE FROM ci_reports WHERE created_at < ${now - RETENTION_DAYS * 86_400_000}`.pipe(
              Effect.asVoid,
            ),
          ),
      };
    }),
  );
}
