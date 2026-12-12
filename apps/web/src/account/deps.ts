import { CiReports } from "@warmbuild/backend/ci-reports";
import { Effect, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { WebConfig } from "../config.ts";
import { GitHubApp } from "../github/github.ts";
import { InviteLinks, linkStatus } from "../invite-links/invite-links.ts";
import { ProductEvents } from "../product-events.ts";
import { cookieOf, INVITE_COOKIE, verifyInvite } from "../sessions.ts";
import { Store } from "../store/store.ts";
import { TeamStore } from "../team/team-store.ts";
import { UsageStats } from "../usage-stats.ts";

export const accountDeps = Effect.gen(function* () {
  return {
    config: yield* WebConfig,
    store: yield* Store,
    stats: yield* UsageStats,
    reports: yield* CiReports,
    team: yield* TeamStore,
    links: yield* InviteLinks,
    app: yield* GitHubApp,
    events: yield* ProductEvents,
  };
});

export type AccountDeps = Effect.Success<typeof accountDeps>;

export const inviteOfRequest = (deps: AccountDeps) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const invite = yield* verifyInvite(
      deps.config.sessionSecret,
      cookieOf(request.headers.cookie, INVITE_COOKIE),
    );
    if (Option.isNone(invite)) return undefined;
    const link = yield* deps.links
      .byCode(invite.value.code)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isSome(link) && linkStatus(link.value) === "active" ? link.value : undefined;
  });
