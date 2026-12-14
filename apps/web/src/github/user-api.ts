import { githubHeaders } from "@warmbuild/backend/github-app";
import { Effect, Redacted, Schema } from "effect";
import { type HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { GitHubInstallation, GitHubUser } from "./github.ts";
import { asGitHubError, GitHubError, unexpectedStatus } from "./github-error.ts";
import { GITHUB_API, jsonBody, okJson } from "./requests.ts";

export interface OAuthApp {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

const INSTALLATIONS_PER_PAGE = 100;
const MAX_INSTALLATION_PAGES = 10;

const OAuthTokenJson = Schema.Struct({
  access_token: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const UserJson = Schema.Struct({
  id: Schema.Number,
  login: Schema.String,
  name: Schema.NullOr(Schema.String),
  avatar_url: Schema.NullOr(Schema.String),
});

const InstallationJson = Schema.Struct({
  id: Schema.Number,
  account: Schema.Struct({ id: Schema.Number, login: Schema.String, type: Schema.String }),
});

const InstallationsPageJson = Schema.Struct({ installations: Schema.Array(InstallationJson) });

const MembershipJson = Schema.Struct({ state: Schema.String, role: Schema.String });

const installationView = (i: typeof InstallationJson.Type): GitHubInstallation => ({
  id: String(i.id),
  account: {
    id: String(i.account.id),
    login: i.account.login,
    type: i.account.type === "Organization" ? "Organization" : "User",
  },
});

const roleOf = (membership: typeof MembershipJson.Type) => {
  if (membership.state !== "active") return undefined;
  return membership.role === "admin" ? "admin" : "member";
};

const appOwnsToken = (client: HttpClient.HttpClient, app: OAuthApp, token: string) =>
  HttpClientRequest.post(`${GITHUB_API}/applications/${encodeURIComponent(app.clientId)}/token`, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "warmbuild",
      "x-github-api-version": "2022-11-28",
    },
  }).pipe(
    HttpClientRequest.basicAuth(app.clientId, app.clientSecret),
    HttpClientRequest.bodyJsonUnsafe({ access_token: token }),
    client.execute,
    Effect.mapError(asGitHubError),
    Effect.flatMap(
      HttpClientResponse.matchStatus({
        404: () => Effect.succeed(false),
        422: () => Effect.succeed(false),
        "2xx": () => Effect.succeed(true),
        orElse: unexpectedStatus("token check"),
      }),
    ),
  );

export const gitHubUserApi = (client: HttpClient.HttpClient, app: OAuthApp) => {
  const asUser = (token: string, path: string) =>
    client
      .get(`${GITHUB_API}${path}`, { headers: githubHeaders(token) })
      .pipe(Effect.mapError(asGitHubError));

  const exchangeCode = (code: string, redirectUri: string) =>
    HttpClientRequest.post("https://github.com/login/oauth/access_token", {
      headers: { accept: "application/json", "user-agent": "warmbuild" },
    }).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        client_id: app.clientId,
        client_secret: Redacted.value(app.clientSecret),
        code,
        redirect_uri: redirectUri,
      }),
      client.execute,
      Effect.mapError(asGitHubError),
      Effect.flatMap((response) =>
        Effect.flatMap(jsonBody(OAuthTokenJson)(response), (body) =>
          body.access_token
            ? Effect.succeed(body.access_token)
            : Effect.fail(
                new GitHubError({ message: `code exchange: ${body.error ?? response.status}` }),
              ),
        ),
      ),
    );

  const user = (token: string) =>
    asUser(token, "/user").pipe(
      Effect.flatMap(okJson(UserJson, "GitHub /user")),
      Effect.map((u): GitHubUser => ({
        id: String(u.id),
        login: u.login,
        name: u.name,
        avatarUrl: u.avatar_url,
      })),
    );

  const installations = (token: string) =>
    Effect.gen(function* () {
      const out: Array<GitHubInstallation> = [];
      for (let page = 1; page <= MAX_INSTALLATION_PAGES; page++) {
        const path = `/user/installations?per_page=${INSTALLATIONS_PER_PAGE}&page=${page}`;
        const body = yield* asUser(token, path).pipe(
          Effect.flatMap(okJson(InstallationsPageJson, "GitHub /user/installations")),
        );
        out.push(...body.installations.map(installationView));
        if (body.installations.length < INSTALLATIONS_PER_PAGE) break;
      }
      return out;
    });

  const orgRole = (token: string, org: string) =>
    asUser(token, `/user/memberships/orgs/${encodeURIComponent(org)}`).pipe(
      Effect.flatMap(
        HttpClientResponse.matchStatus({
          403: () => Effect.succeed(undefined),
          404: () => Effect.succeed(undefined),
          "2xx": (ok) => Effect.map(jsonBody(MembershipJson)(ok), roleOf),
          orElse: unexpectedStatus("org membership"),
        }),
      ),
    );

  const ownsToken = (token: string) => appOwnsToken(client, app, token);

  return { exchangeCode, user, installations, ownsToken, orgRole };
};
