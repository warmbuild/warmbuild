import { Context, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity } from "effect/http-api";
import { CiReport } from "./CiReport.ts";
import { Crash, CrashGroup } from "./Crashes.ts";
import { ModulesView } from "./Modules.ts";
import { EnvironmentView } from "./Environment.ts";
import { TypecheckView } from "./Typecheck.ts";

export class SignedOut extends Schema.TaggedError<SignedOut>()("SignedOut", {}, { httpApiStatus: 401 }) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", { message: Schema.String }, { httpApiStatus: 403 }) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", { message: Schema.String }, { httpApiStatus: 404 }) {}

export class Invalid extends Schema.TaggedError<Invalid>()("Invalid", { message: Schema.String }, { httpApiStatus: 400 }) {}

export class ChooseTenant extends Schema.TaggedError<ChooseTenant>()(
  "ChooseTenant",
  { tenants: Schema.Array(Schema.String) },
  { httpApiStatus: 409 },
) {}

export const TenantStatus = Schema.Literals(["pending", "approved", "revoked"]);
export const Role = Schema.Literals(["admin", "member"]);

export const User = Schema.Struct({ id: Schema.String, login: Schema.String, avatarUrl: Schema.NullOr(Schema.String) });

export const TenantSummary = Schema.Struct({
  id: Schema.String,
  login: Schema.String,
  accountType: Schema.String,
  status: TenantStatus,
  // The signed-in user's role; `admin` for the site admin on any tenant.
  role: Role,
});
export type TenantSummary = typeof TenantSummary.Type;

export const Me = Schema.Struct({
  user: User,
  isAdmin: Schema.Boolean,
  tenants: Schema.Array(TenantSummary),
  installUrl: Schema.NullOr(Schema.String),
  cacheUrl: Schema.String,
  // What workflows put in `uses:` on this stage.
  actionRef: Schema.String,
  // The invite link this browser arrived through (/r/<code>), while it can still be redeemed.
  invite: Schema.optional(Schema.NullOr(Schema.Struct({ code: Schema.String, creditCents: Schema.Number }))),
});
export type Me = typeof Me.Type;

export const Quotas = Schema.Struct({ storageBytes: Schema.Number, egressBytes: Schema.Number, ops: Schema.Number });
export type Quotas = typeof Quotas.Type;

export const Tenant = Schema.Struct({
  id: Schema.String,
  login: Schema.String,
  accountType: Schema.String,
  status: TenantStatus,
  regions: Schema.Array(Schema.String),
  quotas: Quotas,
  usage: Quotas,
  overQuota: Schema.NullOr(Schema.String),
  usageSweptAt: Schema.NullOr(Schema.Number),
  installed: Schema.Boolean,
  createdAt: Schema.Number,
  // The invite link (/r/<code>) the account came through.
  inviteCode: Schema.optional(Schema.NullOr(Schema.String)),
});
export type Tenant =typeof Tenant.Type;

export const ApiToken = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  canWrite: Schema.Boolean,
  createdBy: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
  lastUsedAt: Schema.NullOr(Schema.Number),
});
export type ApiToken = typeof ApiToken.Type;

export const NewToken = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  canWrite: Schema.Boolean,
  expiresInDays: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 366 }))),
});

export const CreatedToken = Schema.Struct({ token: Schema.String, apiToken: ApiToken });

export const WriteRule = Schema.Struct({
  repository: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  ref: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});
export type WriteRule = typeof WriteRule.Type;

export const WriteRules = Schema.Struct({
  // Empty means the default: every repository's default branch.
  rules: Schema.Array(WriteRule).check(Schema.isMaxLength(100)),
});

export const DayStats = Schema.Struct({
  day: Schema.String,
  builds: Schema.Number,
  hits: Schema.Number,
  misses: Schema.Number,
  bytesDown: Schema.Number,
  bytesUp: Schema.Number,
  durationMs: Schema.Number,
});
export type DayStats = typeof DayStats.Type;

export const Stats = Schema.Struct({
  available: Schema.Boolean,
  days: Schema.Array(DayStats),
  // Estimated from the tenant's own builds: hits times the average time a miss costs.
  timeSavedMs: Schema.Number,
});
export type Stats = typeof Stats.Type;

export const Repository = Schema.Struct({ repository: Schema.String, reports: Schema.Number, lastAt: Schema.Number });

const Split = Schema.Record(Schema.String, Schema.Number);

// One CI job on the repository page.
export const JobRow = Schema.Struct({
  id: Schema.Number,
  createdAt: Schema.Number,
  workflow: Schema.String,
  job: Schema.String,
  runId: Schema.String,
  runAttempt: Schema.Number,
  ref: Schema.String,
  sha: Schema.String,
  event: Schema.String,
  pr: Schema.NullOr(Schema.Number),
  wallMs: Schema.Number,
  split: Split,
  cacheHits: Schema.Number,
  cacheMisses: Schema.Number,
  passed: Schema.Number,
  failed: Schema.Number,
  flaky: Schema.Number,
  // Compile tasks that could and could not use the cache (null: the report predates the count).
  cacheable: Schema.optional(Schema.NullOr(Schema.Number)),
  uncacheable: Schema.optional(Schema.NullOr(Schema.Number)),
  // Bytes the job wrote to the cache (null: the report has no cache counters).
  uploadedBytes: Schema.optional(Schema.NullOr(Schema.Number)),
});
export type JobRow = typeof JobRow.Type;

export const FindingView = Schema.Struct({
  kind: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  fix: Schema.String,
  saveMs: Schema.NullOr(Schema.Number),
  items: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
});
export type FindingView = typeof FindingView.Type;

export const SelectionView = Schema.Struct({
  jobs: Schema.Number,
  ranAll: Schema.Number,
  medianShare: Schema.Number,
  medianSelected: Schema.Number,
  medianTotal: Schema.Number,
  savedMsPerJob: Schema.Number,
  savedMs: Schema.Number,
  checkedFailures: Schema.Number,
  misses: Schema.Array(Schema.Struct({ test: Schema.String, sha: Schema.String, runId: Schema.String, at: Schema.Number, pr: Schema.Number })),
});
export type SelectionView = typeof SelectionView.Type;

export const TestCacheView = Schema.Struct({
  jobs: Schema.Number,
  nothingRan: Schema.Number,
  reusedTargets: Schema.Number,
  ranTargets: Schema.Number,
  savedMs: Schema.Number,
  savedMsPerJob: Schema.Number,
});
export type TestCacheView = typeof TestCacheView.Type;

export const Insights = Schema.Struct({
  repository: Schema.String,
  jobs: Schema.Array(JobRow),
  // Median per job over the recent jobs.
  split: Split,
  findings: Schema.Array(FindingView),
  latest: Schema.NullOr(CiReport),
  // Test selection on pull requests, when the repository uses it.
  selection: Schema.NullOr(SelectionView),
  // Test targets skipped because the same products passed before, when the repository uses it.
  testCache: Schema.optional(Schema.NullOr(TestCacheView)),
  // Crashes during the tests, grouped by their top frames (Crashes.ts), newest first.
  crashes: Schema.optional(Schema.Array(CrashGroup)),
  // Slow type-checking and type-check failures, when jobs reported any (Typecheck.ts).
  typecheck: Schema.optional(Schema.NullOr(TypecheckView)),
  // Which modules recompile most, and where the biggest could split (Modules.ts).
  modules: Schema.optional(Schema.NullOr(ModulesView)),
  environment: Schema.optional(Schema.NullOr(EnvironmentView)),
});
export type Insights = typeof Insights.Type;

export const CrashView = Schema.Struct({
  repository: Schema.String,
  reportId: Schema.Number,
  index: Schema.Number,
  job: CiReport.fields.job,
  crash: Crash,
});
export type CrashView = typeof CrashView.Type;

export const AdminTenant = Schema.Struct({
  ...Tenant.fields,
  members: Schema.Number,
  creditCents: Schema.optional(Schema.Number),
});

export const InviteLinkStatus = Schema.Literals(["active", "expired", "exhausted", "disabled"]);

// An invite link the site admin hands out: credit and approval for the accounts that install through it.
export const InviteLink = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  url: Schema.String,
  label: Schema.String,
  creditCents: Schema.Number,
  maxRedemptions: Schema.Number,
  redemptions: Schema.Number,
  createdBy: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
  disabledAt: Schema.NullOr(Schema.Number),
  status: InviteLinkStatus,
});
export type InviteLink = typeof InviteLink.Type;

export const NewInviteLink = Schema.Struct({
  // Empty for a generated code; else 3–40 of a-z, 0-9 and -, starting with a letter or digit.
  code: Schema.String.check(Schema.isMaxLength(40)),
  label: Schema.String.check(Schema.isMaxLength(120)),
  creditCents: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
  maxRedemptions: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
  expiresInDays: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 730 }))),
});

export const InviteRedemption = Schema.Struct({
  tenantId: Schema.String,
  login: Schema.String,
  status: TenantStatus,
  userId: Schema.String,
  userLogin: Schema.NullOr(Schema.String),
  creditCents: Schema.Number,
  createdAt: Schema.Number,
});

export const CreditEntry = Schema.Struct({
  id: Schema.Number,
  amountCents: Schema.Number,
  // invite, grant or usage.
  reason: Schema.String,
  inviteCode: Schema.NullOr(Schema.String),
  note: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.NullOr(Schema.Number),
});

export const Credits = Schema.Struct({ balanceCents: Schema.Number, entries: Schema.Array(CreditEntry) });
export type Credits = typeof Credits.Type;

export const SiteSettings = Schema.Struct({
  // New installations start approved at the default quotas; off, they wait for the admin.
  autoApprove: Schema.Boolean,
});
export type SiteSettings = typeof SiteSettings.Type;

const Count = Schema.Number;

// The admin's Growth page (docs/analytics.md): funnel, sources, invite links, activity.
export const Growth = Schema.Struct({
  days: Schema.Number,
  // False when Analytics Engine could not be read: the D1 parts still show.
  eventsAvailable: Schema.Boolean,
  usageAvailable: Schema.Boolean,
  funnel: Schema.Struct({
    visits: Count,
    installScripts: Count,
    signIns: Count,
    installs: Count,
    approved: Count,
    ciSessions: Count,
    activated: Count,
    warmPullRequests: Count,
  }),
  // Event counts in the period by name, and name:detail (e.g. sign_in:returning).
  events: Schema.Record(Schema.String, Count),
  daily: Schema.Array(Schema.Struct({ day: Schema.String, visits: Count, installScripts: Count, signIns: Count, installs: Count, activated: Count })),
  referrers: Schema.Array(Schema.Struct({ host: Schema.String, visits: Count })),
  campaigns: Schema.Array(Schema.Struct({ source: Schema.String, medium: Schema.String, campaign: Schema.String, visits: Count })),
  invites: Schema.Array(
    Schema.Struct({ code: Schema.String, label: Schema.String, status: InviteLinkStatus, visits: Count, redemptions: Count, totalRedemptions: Count, maxRedemptions: Count }),
  ),
  // Tenants with cache traffic per week (Monday, UTC), the last 12 weeks.
  weeklyActive: Schema.Array(Schema.Struct({ week: Schema.String, tenants: Count })),
  // Of the tenants whose first hit was at least 2 (4) weeks ago, those with cache traffic in their
  // second (fourth) week after it.
  retention: Schema.Struct({
    week2: Schema.Struct({ cohort: Count, retained: Count }),
    week4: Schema.Struct({ cohort: Count, retained: Count }),
  }),
  // Repositories with a pull-request build that hit the cache at least half the time, last 7 days.
  warmRepositories: Schema.NullOr(Count),
});
export type Growth = typeof Growth.Type;

export const RedeemedInviteLink = Schema.Struct({ code: Schema.String, creditCents: Schema.Number, tenant: Tenant });

export const AuditEntry = Schema.Struct({
  id: Schema.Number,
  at: Schema.Number,
  adminId: Schema.String,
  // Null when the entry was written by GitHub ("github") or by auto-approval ("auto").
  adminLogin: Schema.NullOr(Schema.String),
  action: Schema.String,
  tenantId: Schema.NullOr(Schema.String),
  detail: Schema.String,
});

// A Team plan request from the landing page's pricing form, for the admin's Growth page.
export const TeamRequest = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.Number,
  email: Schema.String,
  organization: Schema.String,
  // 1-5, 6-20, 21-100, 100+, or empty when not given.
  size: Schema.String,
  note: Schema.String,
  // The page the form was sent from.
  page: Schema.String,
  userAgent: Schema.String,
});
export type TeamRequest = typeof TeamRequest.Type;

export const CliConfig = Schema.Struct({ githubClientId: Schema.NullOr(Schema.String), cacheUrl: Schema.String, actionRef: Schema.String });

export const CliLogin = Schema.Struct({
  githubToken: Schema.String,
  tenant: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  // A token that can also write. Only an admin of the account gets one; the default reads only.
  write: Schema.optional(Schema.Boolean),
  // The GitHub repositories (owner/name) this Mac builds. A user who is no member of the account
  // gets read access to those of them GitHub lists them as a collaborator on.
  repositories: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(50))),
});

export const CliToken = Schema.Struct({
  token: Schema.String,
  tenant: Schema.String,
  expiresAt: Schema.Number,
  // Set when the token reads only some repositories (GitHub access or an invite): owner/name, or `*`.
  repositories: Schema.optional(Schema.Array(Schema.String)),
});

// How a developer reaches the account: `admin` and `member` through the GitHub App installation
// (organisation members, the owner of a personal account), `github` as a collaborator on a
// repository, `invite` through an invite link.
// `former`: still has tokens or builds on record but none of these any more.
export const Access = Schema.Literals(["admin", "member", "github", "invite", "former"]);

// One developer on the team page: who used the cache and how well it served them (30 days).
export const Developer = Schema.Struct({
  userId: Schema.String,
  login: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  access: Access,
  repositories: Schema.Array(Schema.String),
  // When the repository or invite access ends, if it does.
  accessUntil: Schema.NullOr(Schema.Number),
  tokens: Schema.Number,
  lastUsedAt: Schema.NullOr(Schema.Number),
  builds: Schema.Number,
  lastBuildAt: Schema.NullOr(Schema.Number),
  hits: Schema.Number,
  misses: Schema.Number,
  revoked: Schema.Boolean,
});
export type Developer = typeof Developer.Type;

export const Team = Schema.Struct({
  // False when the build statistics (Analytics Engine) could not be read; the rest still shows.
  statsAvailable: Schema.Boolean,
  developers: Schema.Array(Developer),
});
export type Team = typeof Team.Type;

export const Invite = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  note: Schema.String,
  createdBy: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.Number,
  uses: Schema.Number,
  revoked: Schema.Boolean,
});
export type Invite = typeof Invite.Type;

export const NewInvite = Schema.Struct({
  // owner/name of one of the account's repositories, or `*` for all of them.
  repository: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  note: Schema.String.check(Schema.isMaxLength(120)),
  expiresInDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 90 })),
});

// The link is shown once; Warmbuild keeps only the hash of its code.
export const CreatedInvite = Schema.Struct({ url: Schema.String, invite: Invite });

// GitHub did not answer, or answered with an error.
export class GitHubUnavailable extends Schema.TaggedError<GitHubUnavailable>()(
  "GitHubUnavailable",
  { message: Schema.String },
  { httpApiStatus: 502 },
) {}

// A repository of the account, as its GitHub App installation sees it.
export const GitHubRepository = Schema.Struct({
  fullName: Schema.String,
  private: Schema.Boolean,
  defaultBranch: Schema.String,
});
export type GitHubRepository = typeof GitHubRepository.Type;

// A repository's workflow files on its default branch, for planning the Action's step.
export const RepositoryWorkflows = Schema.Struct({
  repository: Schema.String,
  defaultBranch: Schema.String,
  // False when the App may not read the files (a private repository while the App has no
  // Contents permission): the dashboard asks for the workflow to be pasted instead.
  readable: Schema.Boolean,
  files: Schema.Array(Schema.Struct({ path: Schema.String, text: Schema.String })),
  // True when Warmbuild may open the setup pull request itself: the user is an admin of the
  // account, and the App has the Contents, Workflows and Pull requests permissions (read and
  // write). Otherwise the dashboard shows the change to commit by hand.
  canOpenPullRequest: Schema.Boolean,
  // Why canOpenPullRequest is false, for the dashboard's words.
  pullRequestBlocked: Schema.NullOr(Schema.Literals(["permission", "role"])),
});
export type RepositoryWorkflows = typeof RepositoryWorkflows.Type;

// The pull request Warmbuild opened with the setup change.
export const SetupPullRequest = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  branch: Schema.String,
});
export type SetupPullRequest = typeof SetupPullRequest.Type;

// A workflow the dashboard can start on the default branch to fill the cache.
export const FillWorkflow = Schema.Struct({ name: Schema.String, path: Schema.String });
export type FillWorkflow = typeof FillWorkflow.Type;

// What "Fill the cache now" can do for a repository.
export const CacheFill = Schema.Struct({
  repository: Schema.String,
  defaultBranch: Schema.String,
  // False while the GitHub App lacks the Actions (read and write) permission, or the user is no
  // admin of the account: the dashboard then says how to start the workflow on GitHub.
  canDispatch: Schema.Boolean,
  // Why canDispatch is false, for the dashboard's words.
  blocked: Schema.NullOr(Schema.Literals(["permission", "role"])),
  // The workflows that run the Action: by the names its CI reports carry, or by their files.
  workflows: Schema.Array(FillWorkflow),
});
export type CacheFill = typeof CacheFill.Type;

export const CacheFillResult = Schema.Struct({
  started: Schema.Array(FillWorkflow),
  // Workflows whose file on the default branch has no `workflow_dispatch` trigger yet.
  withoutTrigger: Schema.Array(FillWorkflow),
});
export type CacheFillResult = typeof CacheFillResult.Type;

export const Redeemed = Schema.Struct({ tenant: Schema.String, repository: Schema.String, expiresAt: Schema.Number, webUrl: Schema.String });

export interface UserClaims {
  readonly userId: string;
  readonly login: string;
  readonly isAdmin: boolean;
}

export class CurrentUser extends Context.Service<CurrentUser, UserClaims>()("warmbuild/CurrentUser") {}

export const SESSION_COOKIE = "wb_session";
// Sent by the dashboard on every request that changes something; a cross-site form cannot set it.
export const CSRF_HEADER = "x-warmbuild";

// The browser sends the cookie by itself, so the client needs no middleware of its own.
export class UserAuth extends HttpApiMiddleware.Service<UserAuth, { provides: CurrentUser }>()("warmbuild/UserAuth", {
  requiredForClient: false,
  security: { cookie: HttpApiSecurity.apiKey({ key: SESSION_COOKIE, in: "cookie" }) },
  error: [SignedOut, Forbidden],
}) {}

const TenantParams = { tenantId: Schema.String };

export class AccountGroup extends HttpApiGroup.make("account")
  .add(
    HttpApiEndpoint.get("me", "/api/me", { success: Me }),
    HttpApiEndpoint.get("tenant", "/api/tenants/:tenantId", { params: TenantParams, success: Tenant, error: [NotFound] }),
    HttpApiEndpoint.get("tokens", "/api/tenants/:tenantId/tokens", { params: TenantParams, success: Schema.Array(ApiToken), error: [NotFound] }),
    HttpApiEndpoint.post("createToken", "/api/tenants/:tenantId/tokens", {
      params: TenantParams,
      payload: NewToken,
      success: CreatedToken,
      error: [NotFound, Forbidden],
    }),
    HttpApiEndpoint.delete("revokeToken", "/api/tenants/:tenantId/tokens/:tokenId", {
      params: { ...TenantParams, tokenId: Schema.String },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Forbidden],
    }),
    HttpApiEndpoint.get("rules", "/api/tenants/:tenantId/rules", { params: TenantParams, success: WriteRules, error: [NotFound] }),
    HttpApiEndpoint.put("setRules", "/api/tenants/:tenantId/rules", {
      params: TenantParams,
      payload: WriteRules,
      success: WriteRules,
      error: [NotFound, Forbidden, Invalid],
    }),
    HttpApiEndpoint.get("team", "/api/tenants/:tenantId/team", { params: TenantParams, success: Team, error: [NotFound] }),
    // Ends a developer's tokens and repository access on the account until an admin restores them.
    HttpApiEndpoint.post("revokeDeveloper", "/api/tenants/:tenantId/team/:userId/revoke", {
      params: { ...TenantParams, userId: Schema.String },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Forbidden],
    }),
    HttpApiEndpoint.post("restoreDeveloper", "/api/tenants/:tenantId/team/:userId/restore", {
      params: { ...TenantParams, userId: Schema.String },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Forbidden],
    }),
    HttpApiEndpoint.get("invites", "/api/tenants/:tenantId/invites", { params: TenantParams, success: Schema.Array(Invite), error: [NotFound] }),
    HttpApiEndpoint.post("createInvite", "/api/tenants/:tenantId/invites", {
      params: TenantParams,
      payload: NewInvite,
      success: CreatedInvite,
      error: [NotFound, Forbidden, Invalid],
    }),
    HttpApiEndpoint.delete("revokeInvite", "/api/tenants/:tenantId/invites/:inviteId", {
      params: { ...TenantParams, inviteId: Schema.String },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Forbidden],
    }),
    // The signed-in user takes up an invite: read access to its repository until it expires.
    HttpApiEndpoint.post("redeemInvite", "/api/invites/redeem", {
      payload: Schema.Struct({ code: Schema.String.check(Schema.isMaxLength(200)) }),
      success: Redeemed,
      error: [NotFound, Forbidden],
    }),
    HttpApiEndpoint.get("credits", "/api/tenants/:tenantId/credits", { params: TenantParams, success: Credits, error: [NotFound] }),
    // Redeems the invite link this browser arrived through for an account the user is an admin of.
    HttpApiEndpoint.post("redeemInviteLink", "/api/tenants/:tenantId/invite-link", {
      params: TenantParams,
      success: RedeemedInviteLink,
      error: [NotFound, Forbidden, Invalid],
    }),
    HttpApiEndpoint.get("stats", "/api/tenants/:tenantId/stats", { params: TenantParams, success: Stats, error: [NotFound] }),
    HttpApiEndpoint.get("repositories", "/api/tenants/:tenantId/repositories", { params: TenantParams, success: Schema.Array(Repository), error: [NotFound] }),
    // Where a repository's CI minutes go, from the reports its jobs uploaded.
    HttpApiEndpoint.get("insights", "/api/tenants/:tenantId/insights", {
      params: TenantParams,
      query: { repository: Schema.String },
      success: Insights,
      error: [NotFound],
    }),
    // The account's repositories on GitHub, to choose one to set up CI for. Admins only: the
    // names of private repositories are not every member's to see.
    HttpApiEndpoint.get("githubRepositories", "/api/tenants/:tenantId/github/repositories", {
      params: TenantParams,
      success: Schema.Array(GitHubRepository),
      error: [NotFound, Forbidden, GitHubUnavailable],
    }),
    // One repository's workflow files, for an admin of the account or a collaborator on it.
    HttpApiEndpoint.get("workflows", "/api/tenants/:tenantId/github/workflows", {
      params: TenantParams,
      query: { repository: Schema.String },
      success: RepositoryWorkflows,
      error: [NotFound, GitHubUnavailable],
    }),
    // Commits the planned change on a new branch and opens the pull request. Admins only.
    HttpApiEndpoint.post("openSetupPullRequest", "/api/tenants/:tenantId/github/setup-pull-request", {
      params: TenantParams,
      payload: Schema.Struct({ repository: Schema.String.check(Schema.isMaxLength(201)) }),
      success: SetupPullRequest,
      error: [NotFound, Forbidden, Invalid, GitHubUnavailable],
    }),
    // Whether the dashboard can start the repository's Warmbuild workflows on its default branch.
    HttpApiEndpoint.get("cacheFill", "/api/tenants/:tenantId/github/fill", {
      params: TenantParams,
      query: { repository: Schema.String },
      success: CacheFill,
      error: [NotFound, GitHubUnavailable],
    }),
    // Starts them, so a run that may write fills the cache. Admins of the account only.
    HttpApiEndpoint.post("fillCache", "/api/tenants/:tenantId/github/fill", {
      params: TenantParams,
      payload: Schema.Struct({ repository: Schema.String.check(Schema.isMaxLength(201)) }),
      success: CacheFillResult,
      error: [NotFound, Forbidden, Invalid, GitHubUnavailable],
    }),
    // One crash of one job's report, with its full symbolicated text.
    HttpApiEndpoint.get("crash", "/api/tenants/:tenantId/ci-reports/:reportId/crashes/:index", {
      params: { ...TenantParams, reportId: Schema.NumberFromString, index: Schema.NumberFromString },
      success: CrashView,
      error: [NotFound],
    }),
  )
  .middleware(UserAuth) {}

export class AdminGroup extends HttpApiGroup.make("admin")
  .add(
    HttpApiEndpoint.get("tenants", "/api/admin/tenants", { success: Schema.Array(AdminTenant) }),
    HttpApiEndpoint.post("setStatus", "/api/admin/tenants/:tenantId/status", {
      params: TenantParams,
      payload: Schema.Struct({ status: TenantStatus }),
      success: Tenant,
      error: [NotFound],
    }),
    HttpApiEndpoint.put("setQuotas", "/api/admin/tenants/:tenantId/quotas", {
      params: TenantParams,
      payload: Quotas,
      success: Tenant,
      error: [NotFound, Invalid],
    }),
    HttpApiEndpoint.get("audit", "/api/admin/audit", { success: Schema.Array(AuditEntry) }),
    HttpApiEndpoint.get("teamRequests", "/api/admin/team-requests", {
      success: Schema.Array(TeamRequest),
    }),
    HttpApiEndpoint.get("growth", "/api/admin/growth", {
      query: { days: Schema.optional(Schema.Literals(["7", "30", "90"])) },
      success: Growth,
    }),
    HttpApiEndpoint.get("settings", "/api/admin/settings", { success: SiteSettings }),
    HttpApiEndpoint.put("setSettings", "/api/admin/settings", { payload: SiteSettings, success: SiteSettings }),
    HttpApiEndpoint.get("inviteLinks", "/api/admin/invite-links", { success: Schema.Array(InviteLink) }),
    HttpApiEndpoint.post("createInviteLink", "/api/admin/invite-links", { payload: NewInviteLink, success: InviteLink, error: [Invalid] }),
    HttpApiEndpoint.post("setInviteLinkActive", "/api/admin/invite-links/:linkId/active", {
      params: { linkId: Schema.String },
      payload: Schema.Struct({ active: Schema.Boolean }),
      success: InviteLink,
      error: [NotFound],
    }),
    HttpApiEndpoint.get("inviteLinkRedemptions", "/api/admin/invite-links/:linkId/redemptions", {
      params: { linkId: Schema.String },
      success: Schema.Array(InviteRedemption),
      error: [NotFound],
    }),
  )
  .middleware(UserAuth) {}

export class CliGroup extends HttpApiGroup.make("cli").add(
  HttpApiEndpoint.get("config", "/api/cli/config", { success: CliConfig }),
  // Trades a GitHub user token from the device flow for a Warmbuild API token of an account the user
  // belongs to: read-only, or read-write for an account admin who asks for it.
  HttpApiEndpoint.post("login", "/api/cli/login", { payload: CliLogin, success: CliToken, error: [SignedOut, Forbidden, ChooseTenant] }),
) {}

export class WebApi extends HttpApi.make("warmbuild-web").add(AccountGroup).add(AdminGroup).add(CliGroup) {}
