import { type CliLogin, SignedOut, WebApi } from "@warmbuild/api";
import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { requireTenantAdmin, storeDown } from "../api-access.ts";
import { DAY_MS } from "../sessions.ts";
import {
  type Candidate,
  chosenCandidate,
  loginCandidates,
  noCandidateError,
} from "./login-candidates.ts";
import { WebConfig } from "../config.ts";
import { GitHub, GitHubApp, type GitHubUser } from "../github/github.ts";
import { membershipsOf } from "../github/memberships.ts";
import { ProductEvents } from "../product-events.ts";
import { Store } from "../store/store.ts";
import { checkRepositories } from "../team/access.ts";
import { TeamStore } from "../team/team-store.ts";

const CLI_TOKEN_DAYS = 90;
const TOKEN_NAME_LENGTH = 200;

type LoginPayload = typeof CliLogin.Type;

const defaultTokenName = (
  payload: LoginPayload,
  user: GitHubUser,
  chosen: Candidate,
  scoped: boolean,
) => {
  const write = payload.write ? ", write" : "";
  const repositories = scoped ? `, ${chosen.repositories.join(" ")}` : "";
  return `warmbuild login (${user.login})${write}${repositories}`.slice(0, TOKEN_NAME_LENGTH);
};

const roleOf = (chosen: Candidate) => (chosen.role === "admin" ? "admin" : "member");

// A repository-scoped token ends with the access it was granted, never later than the CLI limit.
const tokenExpiry = (chosen: Candidate, scoped: boolean) => {
  const maxAt = Date.now() + CLI_TOKEN_DAYS * DAY_MS;
  if (!scoped || chosen.until === null) return maxAt;
  return Math.min(maxAt, chosen.until);
};

export const CliLive = HttpApiBuilder.group(
  WebApi,
  "cli",
  Effect.fn(function* (handlers) {
    const config = yield* WebConfig;
    const events = yield* ProductEvents;
    const store = yield* Store;
    const github = yield* GitHub;
    const app = yield* GitHubApp;
    const team = yield* TeamStore;

    const signedInUser = (githubToken: string) =>
      Effect.gen(function* () {
        // Only a token GitHub issued to this App: another app's token lists that app's
        // installations, and would sign its holder in to accounts that never installed Warmbuild.
        const own = yield* github
          .ownsToken(githubToken)
          .pipe(Effect.mapError(() => new SignedOut()));
        if (!own) return yield* new SignedOut();
        const user = yield* github.user(githubToken).pipe(Effect.mapError(() => new SignedOut()));
        const memberships = yield* membershipsOf(githubToken).pipe(
          Effect.provideService(GitHub, github),
          Effect.mapError(() => new SignedOut()),
        );
        return { user, memberships };
      });

    const checkNamedRepositories = (user: GitHubUser, repositories: ReadonlyArray<string>) => {
      if (repositories.length === 0) return Effect.void;
      return checkRepositories(user, repositories).pipe(
        Effect.provideService(TeamStore, team),
        Effect.provideService(GitHubApp, app),
        Effect.catch(storeDown),
      );
    };

    const login = ({ payload }: { readonly payload: LoginPayload }) =>
      Effect.gen(function* () {
        const { user, memberships } = yield* signedInUser(payload.githubToken);
        const signedIn = yield* store.signIn(user, memberships).pipe(Effect.catch(storeDown));
        yield* events.record({
          name: "cli_login",
          detail: signedIn.newUser ? "new" : "returning",
        });
        yield* checkNamedRepositories(user, payload.repositories ?? []);
        const access = yield* team.accessOf(user.id).pipe(Effect.catch(storeDown));
        const all = yield* loginCandidates(team, memberships, access, user.id);
        const chosen = chosenCandidate(all, payload.tenant);
        if (!chosen) return yield* noCandidateError(payload, all);
        if (payload.write) yield* requireTenantAdmin(roleOf(chosen), "create write tokens");
        const scoped = chosen.role === undefined;
        const expiresAt = tokenExpiry(chosen, scoped);
        const created = yield* store
          .createToken(chosen.id, user.id, {
            name: payload.name ?? defaultTokenName(payload, user, chosen, scoped),
            canWrite: payload.write === true && !scoped,
            expiresAt,
            scope: scoped ? "repositories" : "account",
          })
          .pipe(Effect.catch(storeDown));
        return {
          token: created.token,
          tenant: chosen.login,
          expiresAt,
          ...(scoped ? { repositories: chosen.repositories } : {}),
        };
      });

    return handlers
      .handle("config", () =>
        Effect.succeed({
          githubClientId: Option.getOrNull(config.githubClientId),
          cacheUrl: config.cacheUrl,
          actionRef: config.actionRef,
        }),
      )
      .handle("login", login);
  }),
);
