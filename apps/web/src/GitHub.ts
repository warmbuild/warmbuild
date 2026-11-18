import { githubHeaders, importAppKey, installationToken } from "@warmbuild/backend/GitHubApp";
import { Context, Effect, Layer, Schema } from "effect";

export class GitHubError extends Schema.TaggedError<GitHubError>()("GitHubError", { message: Schema.String }) {}

export interface GitHubUser {
  readonly id: string;
  readonly login: string;
  readonly name: string | null;
  readonly avatarUrl: string | null;
}

export interface GitHubInstallation {
  readonly id: string;
  readonly account: { readonly id: string; readonly login: string; readonly type: "Organization" | "User" };
}

// What the web Worker asks GitHub on behalf of a signed-in user (user-to-server tokens).
export class GitHub extends Context.Service<
  GitHub,
  {
    readonly exchangeCode: (code: string, redirectUri: string) => Effect.Effect<string, GitHubError>;
    readonly user: (token: string) => Effect.Effect<GitHubUser, GitHubError>;
    // Installations of this app the user can access.
    readonly installations: (token: string) => Effect.Effect<ReadonlyArray<GitHubInstallation>, GitHubError>;
    readonly orgRole: (token: string, org: string) => Effect.Effect<"admin" | "member" | undefined, GitHubError>;
    // Whether GitHub issued the token to this App. A token of another app lists that app's
    // installations, so it must never sign anyone in here.
    readonly ownsToken: (token: string) => Effect.Effect<boolean, GitHubError>;
  }
>()("warmbuild/GitHub") {
  static readonly live = (options: { readonly clientId: string; readonly clientSecret: string }) =>
    Layer.succeed(GitHub, {
      exchangeCode: (code, redirectUri) =>
        call(async () => {
          const response = await fetch("https://github.com/login/oauth/access_token", {
            method: "POST",
            headers: { accept: "application/json", "content-type": "application/json", "user-agent": "warmbuild" },
            body: JSON.stringify({ client_id: options.clientId, client_secret: options.clientSecret, code, redirect_uri: redirectUri }),
          });
          const body = (await response.json()) as { access_token?: string; error?: string };
          if (!body.access_token) throw new Error(`code exchange: ${body.error ?? response.status}`);
          return body.access_token;
        }),
      user: (token) =>
        call(async () => {
          const u = (await get(token, "/user")) as { id: number; login: string; name: string | null; avatar_url: string | null };
          return { id: String(u.id), login: u.login, name: u.name, avatarUrl: u.avatar_url };
        }),
      installations: (token) =>
        call(async () => {
          const out: Array<GitHubInstallation> = [];
          for (let page = 1; page <= 10; page++) {
            const body = (await get(token, `/user/installations?per_page=100&page=${page}`)) as {
              installations: Array<{ id: number; account: { id: number; login: string; type: string } }>;
            };
            for (const i of body.installations) {
              out.push({
                id: String(i.id),
                account: { id: String(i.account.id), login: i.account.login, type: i.account.type === "Organization" ? "Organization" : "User" },
              });
            }
            if (body.installations.length < 100) break;
          }
          return out;
        }),
      ownsToken: (token) =>
        call(async () => {
          const response = await fetch(`https://api.github.com/applications/${encodeURIComponent(options.clientId)}/token`, {
            method: "POST",
            headers: {
              authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`,
              accept: "application/vnd.github+json",
              "content-type": "application/json",
              "user-agent": "warmbuild",
              "x-github-api-version": "2022-11-28",
            },
            body: JSON.stringify({ access_token: token }),
          });
          if (response.status === 404 || response.status === 422) return false;
          if (!response.ok) throw new Error(`token check ${response.status}`);
          return true;
        }),
      orgRole: (token, org) =>
        call(async () => {
          const response = await fetch(`https://api.github.com/user/memberships/orgs/${encodeURIComponent(org)}`, { headers: githubHeaders(token) });
          if (response.status === 404 || response.status === 403) return undefined;
          if (!response.ok) throw new Error(`org membership ${response.status}`);
          const body = (await response.json()) as { state: string; role: string };
          if (body.state !== "active") return undefined;
          return body.role === "admin" ? "admin" : "member";
        }),
    });

  static readonly unconfigured = Layer.succeed(GitHub, {
    exchangeCode: () => Effect.fail(new GitHubError({ message: "the GitHub App is not configured" })),
    user: () => Effect.fail(new GitHubError({ message: "the GitHub App is not configured" })),
    installations: () => Effect.succeed([]),
    orgRole: () => Effect.succeed(undefined),
    ownsToken: () => Effect.succeed(false),
  });
}

const call = <A>(f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (e) => new GitHubError({ message: String(e instanceof Error ? e.message : e) }) });

const get = async (token: string, path: string) => {
  const response = await fetch(`https://api.github.com${path}`, { headers: githubHeaders(token) });
  if (!response.ok) throw new Error(`GitHub ${path.split("?")[0]} ${response.status}`);
  return response.json();
};

export interface AppRepository {
  // owner/name as GitHub spells it.
  readonly fullName: string;
  readonly ownerId: string;
  readonly private: boolean;
}

// What the web Worker asks GitHub as the App, through an account's installation: whether a user
// may read one of its repositories. Used at `warmbuild login` and by the daily re-check, so no user
// token has to be kept. "Collaborator" is GitHub's own answer: explicit collaborators, and for an
// organisation also members with access through the base permission or a team. It does not count
// everyone on a public repository.
export class GitHubApp extends Context.Service<
  GitHubApp,
  {
    // Undefined when the installation cannot see the repository (or it does not exist).
    readonly repository: (installationId: string, repository: string) => Effect.Effect<AppRepository | undefined, GitHubError>;
    readonly isCollaborator: (installationId: string, repository: string, login: string) => Effect.Effect<boolean, GitHubError>;
    // The user's current login (logins can change; ids do not). Undefined when the user is gone.
    readonly loginOf: (installationId: string, userId: string) => Effect.Effect<string | undefined, GitHubError>;
  }
>()("warmbuild/GitHubApp") {
  static readonly live = (options: { readonly appId: string; readonly privateKey: string }) => {
    let key: Promise<CryptoKey> | undefined;
    const tokens = new Map<string, { readonly token: string; readonly until: number }>();
    const tokenFor = async (installationId: string) => {
      const hit = tokens.get(installationId);
      if (hit && hit.until > Date.now()) return hit.token;
      key ??= importAppKey(options.privateKey);
      const token = await installationToken(options.appId, await key, installationId);
      // GitHub's installation tokens last an hour.
      tokens.set(installationId, { token, until: Date.now() + 50 * 60_000 });
      return token;
    };
    const request = async (installationId: string, path: string) => fetch(`https://api.github.com${path}`, { headers: githubHeaders(await tokenFor(installationId)) });
    const repoPath = (repository: string) => repository.split("/").map(encodeURIComponent).join("/");
    return Layer.succeed(GitHubApp, {
      repository: (installationId, repository) =>
        call(async () => {
          const response = await request(installationId, `/repos/${repoPath(repository)}`);
          if (response.status === 404 || response.status === 403) return undefined;
          if (!response.ok) throw new Error(`GitHub /repos ${response.status}`);
          const r = (await response.json()) as { full_name: string; private: boolean; owner: { id: number } };
          return { fullName: r.full_name, ownerId: String(r.owner.id), private: r.private };
        }),
      isCollaborator: (installationId, repository, login) =>
        call(async () => {
          const response = await request(installationId, `/repos/${repoPath(repository)}/collaborators/${encodeURIComponent(login)}`);
          if (response.status === 204) return true;
          if (response.status === 404) return false;
          throw new Error(`GitHub collaborator check ${response.status}`);
        }),
      loginOf: (installationId, userId) =>
        call(async () => {
          const response = await request(installationId, `/user/${encodeURIComponent(userId)}`);
          if (response.status === 404) return undefined;
          if (!response.ok) throw new Error(`GitHub /user ${response.status}`);
          return ((await response.json()) as { login: string }).login;
        }),
    });
  };

  static readonly unconfigured = Layer.succeed(GitHubApp, {
    repository: () => Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    isCollaborator: () => Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
    loginOf: () => Effect.fail(new GitHubError({ message: "the GitHub App key is not configured" })),
  });
}
