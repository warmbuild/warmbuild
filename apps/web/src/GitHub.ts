import { githubHeaders } from "@warmbuild/backend/GitHubApp";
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
  });
}

const call = <A>(f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (e) => new GitHubError({ message: String(e instanceof Error ? e.message : e) }) });

const get = async (token: string, path: string) => {
  const response = await fetch(`https://api.github.com${path}`, { headers: githubHeaders(token) });
  if (!response.ok) throw new Error(`GitHub ${path.split("?")[0]} ${response.status}`);
  return response.json();
};
