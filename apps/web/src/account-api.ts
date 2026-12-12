import { WebApi } from "@warmbuild/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { accountDeps } from "./account-deps.ts";
import { repositoryHandlers } from "./repository-api.ts";
import { teamHandlers } from "./team-api.ts";
import { tenantHandlers } from "./tenant-api.ts";
import { tokenHandlers } from "./token-api.ts";

export const AccountLive = HttpApiBuilder.group(
  WebApi,
  "account",
  Effect.fn(function* (handlers) {
    const deps = yield* accountDeps;
    const team = teamHandlers(deps);
    const tenant = tenantHandlers(deps);
    const tokens = tokenHandlers(deps);
    const repository = repositoryHandlers(deps);
    return handlers
      .handle("team", team.teamOf)
      .handle("revokeDeveloper", team.revokeDeveloper)
      .handle("restoreDeveloper", team.restoreDeveloper)
      .handle("invites", team.invites)
      .handle("createInvite", team.createInvite)
      .handle("revokeInvite", team.revokeInvite)
      .handle("redeemInvite", team.redeemInvite)
      .handle("credits", tenant.credits)
      .handle("redeemInviteLink", tenant.redeemLink)
      .handle("me", tenant.me)
      .handle("tenant", tenant.tenantOf)
      .handle("tokens", tokens.tokens)
      .handle("createToken", tokens.createToken)
      .handle("revokeToken", tokens.revokeToken)
      .handle("rules", tokens.rules)
      .handle("setRules", tokens.setRules)
      .handle("stats", repository.tenantStats)
      .handle("repositories", repository.repositories)
      .handle("insights", repository.insights)
      .handle("githubRepositories", repository.githubRepositoriesOf)
      .handle("workflows", repository.workflows)
      .handle("openSetupPullRequest", repository.openPullRequest)
      .handle("cacheFill", repository.fillState)
      .handle("fillCache", repository.startFill)
      .handle("crash", repository.crash);
  }),
);
