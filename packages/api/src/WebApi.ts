import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import {
  ApiToken,
  CreatedToken,
  Credits,
  Me,
  NewToken,
  Tenant,
  WriteRules,
} from "./web-api-account.ts";
import { RedeemedInviteLink } from "./web-api-admin.ts";
import { AdminGroup } from "./web-api-admin-group.ts";
import { UserAuth } from "./web-api-auth.ts";
import { CliGroup } from "./web-api-cli-group.ts";
import { Forbidden, GitHubUnavailable, Invalid, NotFound } from "./web-api-errors.ts";
import {
  CacheFill,
  CacheFillResult,
  GitHubRepository,
  RepositoryWorkflows,
  SetupPullRequest,
} from "./web-api-github.ts";
import { CrashView, Insights, Repository, Stats } from "./web-api-insights.ts";
import { CreatedInvite, Invite, NewInvite, Redeemed, Team } from "./web-api-team.ts";

const TenantParams = { tenantId: Schema.String };
const RepositoryQuery = { repository: Schema.String };
const RepositoryPayload = Schema.Struct({
  repository: Schema.String.check(Schema.isMaxLength(201)),
});

export class AccountGroup extends HttpApiGroup.make("account")
  .add(
    HttpApiEndpoint.get("me", "/api/me", { success: Me }),
    HttpApiEndpoint.get("tenant", "/api/tenants/:tenantId", {
      params: TenantParams,
      success: Tenant,
      error: [NotFound],
    }),
    HttpApiEndpoint.get("tokens", "/api/tenants/:tenantId/tokens", {
      params: TenantParams,
      success: Schema.Array(ApiToken),
      error: [NotFound],
    }),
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
    HttpApiEndpoint.get("rules", "/api/tenants/:tenantId/rules", {
      params: TenantParams,
      success: WriteRules,
      error: [NotFound],
    }),
    HttpApiEndpoint.put("setRules", "/api/tenants/:tenantId/rules", {
      params: TenantParams,
      payload: WriteRules,
      success: WriteRules,
      error: [NotFound, Forbidden, Invalid],
    }),
    HttpApiEndpoint.get("team", "/api/tenants/:tenantId/team", {
      params: TenantParams,
      success: Team,
      error: [NotFound],
    }),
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
    HttpApiEndpoint.get("invites", "/api/tenants/:tenantId/invites", {
      params: TenantParams,
      success: Schema.Array(Invite),
      error: [NotFound],
    }),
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
    HttpApiEndpoint.post("redeemInvite", "/api/invites/redeem", {
      payload: Schema.Struct({ code: Schema.String.check(Schema.isMaxLength(200)) }),
      success: Redeemed,
      error: [NotFound, Forbidden],
    }),
    HttpApiEndpoint.get("credits", "/api/tenants/:tenantId/credits", {
      params: TenantParams,
      success: Credits,
      error: [NotFound],
    }),
    HttpApiEndpoint.post("redeemInviteLink", "/api/tenants/:tenantId/invite-link", {
      params: TenantParams,
      success: RedeemedInviteLink,
      error: [NotFound, Forbidden, Invalid],
    }),
    HttpApiEndpoint.get("stats", "/api/tenants/:tenantId/stats", {
      params: TenantParams,
      success: Stats,
      error: [NotFound],
    }),
    HttpApiEndpoint.get("repositories", "/api/tenants/:tenantId/repositories", {
      params: TenantParams,
      success: Schema.Array(Repository),
      error: [NotFound],
    }),
    HttpApiEndpoint.get("insights", "/api/tenants/:tenantId/insights", {
      params: TenantParams,
      query: RepositoryQuery,
      success: Insights,
      error: [NotFound],
    }),
    HttpApiEndpoint.get("githubRepositories", "/api/tenants/:tenantId/github/repositories", {
      params: TenantParams,
      success: Schema.Array(GitHubRepository),
      error: [NotFound, Forbidden, GitHubUnavailable],
    }),
    HttpApiEndpoint.get("workflows", "/api/tenants/:tenantId/github/workflows", {
      params: TenantParams,
      query: RepositoryQuery,
      success: RepositoryWorkflows,
      error: [NotFound, GitHubUnavailable],
    }),
    HttpApiEndpoint.post(
      "openSetupPullRequest",
      "/api/tenants/:tenantId/github/setup-pull-request",
      {
        params: TenantParams,
        payload: RepositoryPayload,
        success: SetupPullRequest,
        error: [NotFound, Forbidden, Invalid, GitHubUnavailable],
      },
    ),
    HttpApiEndpoint.get("cacheFill", "/api/tenants/:tenantId/github/fill", {
      params: TenantParams,
      query: RepositoryQuery,
      success: CacheFill,
      error: [NotFound, GitHubUnavailable],
    }),
    HttpApiEndpoint.post("fillCache", "/api/tenants/:tenantId/github/fill", {
      params: TenantParams,
      payload: RepositoryPayload,
      success: CacheFillResult,
      error: [NotFound, Forbidden, Invalid, GitHubUnavailable],
    }),
    HttpApiEndpoint.get("crash", "/api/tenants/:tenantId/ci-reports/:reportId/crashes/:index", {
      params: {
        ...TenantParams,
        reportId: Schema.NumberFromString,
        index: Schema.NumberFromString,
      },
      success: CrashView,
      error: [NotFound],
    }),
  )
  .middleware(UserAuth) {}

export class WebApi extends HttpApi.make("warmbuild-web")
  .add(AccountGroup)
  .add(AdminGroup)
  .add(CliGroup) {}
