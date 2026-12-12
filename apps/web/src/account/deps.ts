import { CiReports } from "@warmbuild/backend/ci-reports";
import { Effect, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { WebEnv } from "../env.ts";
import { GitHubApp } from "../github/github.ts";
import { InviteLinks, linkStatus } from "../invite-links/invite-links.ts";
import { cookieOf, INVITE_COOKIE, verifyInvite } from "../sessions.ts";
import { Store } from "../store/store.ts";
import { TeamStore } from "../team/team-store.ts";
import { UsageStats } from "../usage-stats.ts";

export const accountDeps = Effect.gen(function* () {
  return {
    env: yield* WebEnv,
    store: yield* Store,
    stats: yield* UsageStats,
    reports: yield* CiReports,
    team: yield* TeamStore,
    links: yield* InviteLinks,
    app: yield* GitHubApp,
  };
});

export type AccountDeps = Effect.Success<typeof accountDeps>;

export const inviteOfRequest = (deps: AccountDeps) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const invite = yield* Effect.promise(() =>
      verifyInvite(deps.env.SESSION_SECRET, cookieOf(request.headers.cookie, INVITE_COOKIE)),
    );
    if (!invite) return undefined;
    const link = yield* deps.links
      .byCode(invite.code)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isSome(link) && linkStatus(link.value) === "active" ? link.value : undefined;
  });
