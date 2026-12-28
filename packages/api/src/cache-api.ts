import { Context, Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
} from "effect/http-api";
import { BranchFailures } from "./branch-failures.ts";
import { CiReport, TestCacheKey, TestResultSource } from "./ci-report/ci-report.ts";
import { TestKinds, TestStat } from "./test-stats.ts";
import { NotFound } from "./web-api/errors.ts";
import { Insights, Repository } from "./web-api/insights.ts";

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

export class NotApproved extends Schema.TaggedError<NotApproved>()(
  "NotApproved",
  { tenant: Schema.String, status: Schema.String },
  { httpApiStatus: 403 },
) {}

export class QuotaExceeded extends Schema.TaggedError<QuotaExceeded>()(
  "QuotaExceeded",
  { quota: Schema.String },
  { httpApiStatus: 429 },
) {}

export class CacheDisabled extends Schema.TaggedError<CacheDisabled>()(
  "CacheDisabled",
  {},
  { httpApiStatus: 503 },
) {}

export class BadBatch extends Schema.TaggedError<BadBatch>()(
  "BadBatch",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

export const Credential = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("oidc"), token: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("apiToken"), token: Schema.String }),
]);
export type Credential = typeof Credential.Type;

export const Session = Schema.Struct({
  token: Schema.String,
  expiresAt: Schema.Number,
  tenantId: Schema.String,
  tenant: Schema.String,
  canWrite: Schema.Boolean,
});
export type Session = typeof Session.Type;

export const TestHints = Schema.Struct({
  failing: Schema.Array(Schema.String),
  flaky: Schema.Array(Schema.String),
  baselines: Schema.optional(Schema.Array(Schema.String)),
});
export type TestHints = typeof TestHints.Type;

export const TestResultsQuery = Schema.Struct({
  keys: Schema.Array(TestCacheKey).check(Schema.isMaxLength(200)),
});
export const TestResult = Schema.Struct({
  key: TestCacheKey,
  target: Schema.String,
  ...TestResultSource.fields,
});
export type TestResult = typeof TestResult.Type;

export const BuildReport = Schema.Struct({
  hits: Schema.Int,
  misses: Schema.Int,
  durationMs: Schema.Number,
  remoteReads: Schema.Int,
  remoteWrites: Schema.Int,
  bytesDown: Schema.Number,
  bytesUp: Schema.Number,
});
export type BuildReport = typeof BuildReport.Type;

export type UsagePool = "open-source" | "standard";

export interface SessionClaims {
  readonly tenantId: string;
  readonly tenant: string;
  readonly subject: string;
  readonly repository: string;
  readonly ref: string;
  readonly build: string;
  readonly canWrite: boolean;
  readonly expiresAt: number;
  readonly event?: string;
  readonly pool?: UsagePool;
  readonly repositories?: ReadonlyArray<string>;
}

export class CurrentSession extends Context.Service<CurrentSession, SessionClaims>()(
  "warmbuild/CurrentSession",
) {}

export class SessionAuth extends HttpApiMiddleware.Service<
  SessionAuth,
  { provides: CurrentSession }
>()("warmbuild/SessionAuth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
  error: [Unauthorized, NotApproved, QuotaExceeded, CacheDisabled],
}) {}

const Binary = Schema.Uint8Array.pipe(
  HttpApiSchema.asUint8Array({ contentType: "application/octet-stream" }),
);

export class SessionGroup extends HttpApiGroup.make("session").add(
  HttpApiEndpoint.post("exchange", "/v1/session", {
    payload: Credential,
    success: Session,
    error: [Unauthorized, NotApproved, CacheDisabled],
  }),
) {}

export const StoredCiReport = Schema.Struct({
  id: Schema.Number,
  repository: Schema.String,
  createdAt: Schema.Number,
  report: CiReport,
});
export type StoredCiReport = typeof StoredCiReport.Type;

const RepositoryQuery = { repository: Schema.optional(Schema.String) };
const Limit = Schema.optional(
  Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 200 })),
);

export class CacheGroup extends HttpApiGroup.make("cache")
  .add(
    HttpApiEndpoint.post("batch", "/v1/batch", {
      payload: Binary,
      success: Binary,
      error: BadBatch,
    }),
    HttpApiEndpoint.post("report", "/v1/report", {
      payload: BuildReport,
      success: HttpApiSchema.NoContent,
    }),
    HttpApiEndpoint.post("ciReport", "/v1/ci-report", {
      payload: CiReport,
      success: HttpApiSchema.NoContent,
      error: BadBatch,
    }),
    HttpApiEndpoint.get("testHints", "/v1/test-hints", {
      query: {
        repository: Schema.optional(Schema.String),
        pr: Schema.optional(Schema.NumberFromString),
      },
      success: TestHints,
      error: BadBatch,
    }),
    HttpApiEndpoint.get("branchFailures", "/v1/branch-failures", {
      query: { repository: Schema.optional(Schema.String), branch: Schema.optional(Schema.String) },
      success: BranchFailures,
      error: BadBatch,
    }),
    HttpApiEndpoint.post("testResults", "/v1/test-results", {
      payload: TestResultsQuery,
      success: Schema.Struct({ results: Schema.Array(TestResult) }),
      error: BadBatch,
    }),
    HttpApiEndpoint.get("repositories", "/v1/repositories", {
      success: Schema.Array(Repository),
      error: BadBatch,
    }),
    HttpApiEndpoint.get("insights", "/v1/insights", {
      query: { ...RepositoryQuery, limit: Limit },
      success: Insights,
      error: BadBatch,
    }),
    HttpApiEndpoint.get("ciReportById", "/v1/ci-reports/:id", {
      params: { id: Schema.NumberFromString },
      success: StoredCiReport,
      error: [BadBatch, NotFound],
    }),
    HttpApiEndpoint.get("tests", "/v1/tests", {
      query: { ...RepositoryQuery, kind: Schema.Literals(TestKinds), limit: Limit },
      success: Schema.Array(TestStat),
      error: BadBatch,
    }),
  )
  .middleware(SessionAuth) {}

export class HealthGroup extends HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("health", "/", {
    success: Schema.Struct({ service: Schema.String, status: Schema.String }),
  }),
) {}

export class CacheApi extends HttpApi.make("warmbuild-cache")
  .add(HealthGroup)
  .add(SessionGroup)
  .add(CacheGroup) {}

export const Limits = {
  maxOpsPerBatch: 128,
  maxRequestBytes: 48 * 1024 * 1024,
  // A batch response stops adding bodies past this; the rest come back Deferred.
  maxResponseBytes: 32 * 1024 * 1024,
  maxObjectBytes: 90 * 1024 * 1024,
  sessionSeconds: 2 * 60 * 60,
} as const;
