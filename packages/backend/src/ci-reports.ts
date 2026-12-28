import { CiReport } from "@warmbuild/api/ci-report/ci-report";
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
const DAY_MS = 86_400_000;

const toStoreError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError((cause) => new CiReportStoreError({ cause })));

const toStored = (row: typeof ReportRow.Type): StoredReport => ({
  id: row.id,
  repository: row.repository,
  createdAt: row.created_at,
  report: row.data,
});

const toRepository = (row: typeof RepoRow.Type) => ({
  repository: row.repository,
  reports: row.reports,
  lastAt: row.last_at,
});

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
    // Newest first, only the jobs of pull request `pr`.
    readonly recentForPullRequest: (
      tenantId: string,
      repository: string,
      pr: number,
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
      const encode = Schema.encodeSync(Schema.fromJsonString(CiReport));
      const findRecent = SqlSchema.findAll({
        Request: Schema.Struct({
          tenantId: Schema.String,
          repository: Schema.String,
          limit: Schema.Number,
        }),
        Result: ReportRow,
        execute: (r) =>
          sql`SELECT id, repository, created_at, data FROM ci_reports
              WHERE tenant_id = ${r.tenantId} AND repository = ${r.repository}
              ORDER BY created_at DESC LIMIT ${r.limit}`,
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
      const findRecentForPullRequest = SqlSchema.findAll({
        Request: Schema.Struct({
          tenantId: Schema.String,
          repository: Schema.String,
          pr: Schema.Number,
          limit: Schema.Number,
        }),
        Result: ReportRow,
        execute: (r) =>
          sql`SELECT id, repository, created_at, data FROM ci_reports
              WHERE tenant_id = ${r.tenantId} AND repository = ${r.repository} AND pr = ${r.pr}
              ORDER BY created_at DESC LIMIT ${r.limit}`,
      });
      const findOne = SqlSchema.findAll({
        Request: Schema.Struct({ tenantId: Schema.String, id: Schema.Number }),
        Result: ReportRow,
        execute: (r) =>
          sql`SELECT id, repository, created_at, data FROM ci_reports
              WHERE tenant_id = ${r.tenantId} AND id = ${r.id}`,
      });
      const findRepos = SqlSchema.findAll({
        Request: Schema.String,
        Result: RepoRow,
        execute: (tenantId) =>
          sql`SELECT repository, COUNT(*) AS reports, MAX(created_at) AS last_at FROM ci_reports
              WHERE tenant_id = ${tenantId}
              GROUP BY repository ORDER BY last_at DESC`,
      });
      const save = Effect.fnUntraced(function* (row: Parameters<CiReports["Service"]["save"]>[0]) {
        const { report } = row;
        const wallMs = report.finishedAt - report.startedAt;
        yield* sql`INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr,
                started_at, wall_ms, data, created_at)
            VALUES (${row.tenantId}, ${row.repository}, ${row.ref}, ${row.build},
                ${report.job.job}, ${report.job.sha}, ${report.job.event}, ${report.job.pr},
                ${report.startedAt}, ${wallMs}, ${encode(report)}, ${Date.now()})
            ON CONFLICT (tenant_id, build, job, started_at)
            DO UPDATE SET data = excluded.data, wall_ms = excluded.wall_ms`;
      }, toStoreError);
      const prune = Effect.fnUntraced(function* (now: number) {
        yield* sql`DELETE FROM ci_reports WHERE created_at < ${now - RETENTION_DAYS * DAY_MS}`;
      }, toStoreError);
      return {
        save,
        repositories: (tenantId) =>
          toStoreError(findRepos(tenantId)).pipe(Effect.map((rows) => rows.map(toRepository))),
        recent: (tenantId, repository, limit) =>
          toStoreError(findRecent({ tenantId, repository, limit })).pipe(
            Effect.map((rows) => rows.map(toStored)),
          ),
        recentOnRef: (tenantId, repository, ref, limit) =>
          toStoreError(findRecentOnRef({ tenantId, repository, ref, limit })).pipe(
            Effect.map((rows) => rows.map(toStored)),
          ),
        recentForPullRequest: (tenantId, repository, pr, limit) =>
          toStoreError(findRecentForPullRequest({ tenantId, repository, pr, limit })).pipe(
            Effect.map((rows) => rows.map(toStored)),
          ),
        get: (tenantId, id) =>
          toStoreError(findOne({ tenantId, id })).pipe(
            Effect.map(([row]) => (row ? toStored(row) : null)),
          ),
        prune,
      };
    }),
  );
}
