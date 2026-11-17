import { Context, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity } from "effect/http-api";
import { BranchFailures } from "./branch-failures.ts";
import { CiReport, TestCacheKey, TestResultSource } from "./CiReport.ts";
import { TestKinds, TestStat } from "./TestStats.ts";
import { Insights, NotFound, Repository } from "./WebApi.ts";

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

export class CacheDisabled extends Schema.TaggedError<CacheDisabled>()("CacheDisabled", {}, { httpApiStatus: 503 }) {}

export class BadBatch extends Schema.TaggedError<BadBatch>()(
  "BadBatch",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

export const Credential = Schema.Union([
  // A GitHub Actions OIDC token with audience `warmbuild`.
  Schema.Struct({ kind: Schema.Literal("oidc"), token: Schema.String }),
  // A token made in the dashboard.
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

export const TestHints = Schema.Struct({ failing: Schema.Array(Schema.String), flaky: Schema.Array(Schema.String) });
export type TestHints = typeof TestHints.Type;

// Earlier passes of test targets, by test-result cache key (CiReport.ts TestCacheTarget).
export const TestResultsQuery = Schema.Struct({ keys: Schema.Array(TestCacheKey).check(Schema.isMaxLength(200)) });
export const TestResult = Schema.Struct({ key: TestCacheKey, target: Schema.String, ...TestResultSource.fields });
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
  // The GitHub event of a CI session (push, pull_request, …), from the OIDC token. Absent on
  // developers' tokens and on sessions signed before this field existed.
  readonly event?: string;
  // The session's usage pool: "open-source" when GitHub's OIDC token says the repository is
  // public, so its traffic can be counted apart from the account's private repositories.
  // Absent: "standard" (developers' tokens, and sessions signed before this field existed).
  readonly pool?: UsagePool;
  // A developer's token limited to some of the account's repositories (owner/name, lower case):
  // the reports routes answer only for those. Absent: the whole account.
  readonly repositories?: ReadonlyArray<string>;
}

export class CurrentSession extends Context.Service<CurrentSession, SessionClaims>()("warmbuild/CurrentSession") {}

export class SessionAuth extends HttpApiMiddleware.Service<SessionAuth, { provides: CurrentSession }>()(
  "warmbuild/SessionAuth",
  {
    requiredForClient: true,
    security: { bearer: HttpApiSecurity.bearer },
    error: [Unauthorized, NotApproved, QuotaExceeded, CacheDisabled],
  },
) {}

const Binary = Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "application/octet-stream" }));

export class SessionGroup extends HttpApiGroup.make("session").add(
  HttpApiEndpoint.post("exchange", "/v1/session", {
    payload: Credential,
    success: Session,
    error: [Unauthorized, NotApproved, CacheDisabled],
  }),
) {}

// One job's report as the CLI reads it.
export const StoredCiReport = Schema.Struct({ id: Schema.Number, repository: Schema.String, createdAt: Schema.Number, report: CiReport });
export type StoredCiReport = typeof StoredCiReport.Type;

// For the read routes: a CI session reads its own repository; a token names one of its tenant's.
const RepositoryQuery = { repository: Schema.optional(Schema.String) };
const Limit = Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 200 })));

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
    // The CI report of one job (CiReport.ts), from the Action's post step.
    HttpApiEndpoint.post("ciReport", "/v1/ci-report", {
      payload: CiReport,
      success: HttpApiSchema.NoContent,
      error: BadBatch,
    }),
    // Suites that failed or flaked on the default branch lately, for test selection to always run.
    HttpApiEndpoint.get("testHints", "/v1/test-hints", {
      query: { repository: Schema.optional(Schema.String) },
      success: TestHints,
      error: BadBatch,
    }),
    // Tests that failed on the default branch lately, for a red job's summary. The server asks
    // GitHub for the default branch; `branch` names it when GitHub cannot be asked.
    HttpApiEndpoint.get("branchFailures", "/v1/branch-failures", {
      query: { repository: Schema.optional(Schema.String), branch: Schema.optional(Schema.String) },
      success: BranchFailures,
      error: BadBatch,
    }),
    // The test-result cache: a CI job asks which of its test targets passed before with the same
    // products. Results recorded by a job that may write the cache count for every job; any other job's
    // only for later runs on its own ref.
    HttpApiEndpoint.post("testResults", "/v1/test-results", {
      payload: TestResultsQuery,
      success: Schema.Struct({ results: Schema.Array(TestResult) }),
      error: BadBatch,
    }),
    // Read routes for the CLI, the same data as the dashboard's CI report tab.
    HttpApiEndpoint.get("repositories", "/v1/repositories", { success: Schema.Array(Repository), error: BadBatch }),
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

export class CacheApi extends HttpApi.make("warmbuild-cache").add(HealthGroup).add(SessionGroup).add(CacheGroup) {}

// Limits both sides agree on.
export const Limits = {
  maxOpsPerBatch: 128,
  maxRequestBytes: 48 * 1024 * 1024,
  // A batch response stops adding bodies past this; the rest come back Deferred.
  maxResponseBytes: 32 * 1024 * 1024,
  maxObjectBytes: 90 * 1024 * 1024,
  sessionSeconds: 2 * 60 * 60,
} as const;
