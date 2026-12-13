import { githubHeaders } from "@warmbuild/backend/github-app";
import { Redacted } from "effect";
import type { GitHubInstallation, GitHubUser } from "./github.ts";
import { getJson, GITHUB_API } from "./requests.ts";

export interface OAuthApp {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

const INSTALLATIONS_PER_PAGE = 100;
const MAX_INSTALLATION_PAGES = 10;

interface InstallationJson {
  id: number;
  account: { id: number; login: string; type: string };
}

export const exchangeCode = async (app: OAuthApp, code: string, redirectUri: string) => {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": "warmbuild",
    },
    body: JSON.stringify({
      client_id: app.clientId,
      client_secret: Redacted.value(app.clientSecret),
      code,
      redirect_uri: redirectUri,
    }),
  });
  const body = (await response.json()) as { access_token?: string; error?: string };
  if (!body.access_token) throw new Error(`code exchange: ${body.error ?? response.status}`);
  return body.access_token;
};

export const fetchUser = async (token: string): Promise<GitHubUser> => {
  const u = (await getJson(token, "/user")) as {
    id: number;
    login: string;
    name: string | null;
    avatar_url: string | null;
  };
  return { id: String(u.id), login: u.login, name: u.name, avatarUrl: u.avatar_url };
};

const installationView = (i: InstallationJson): GitHubInstallation => ({
  id: String(i.id),
  account: {
    id: String(i.account.id),
    login: i.account.login,
    type: i.account.type === "Organization" ? "Organization" : "User",
  },
});

export const fetchInstallations = async (token: string) => {
  const out: Array<GitHubInstallation> = [];
  for (let page = 1; page <= MAX_INSTALLATION_PAGES; page++) {
    const path = `/user/installations?per_page=${INSTALLATIONS_PER_PAGE}&page=${page}`;
    const body = (await getJson(token, path)) as { installations: Array<InstallationJson> };
    out.push(...body.installations.map(installationView));
    if (body.installations.length < INSTALLATIONS_PER_PAGE) break;
  }
  return out;
};

export const appOwnsToken = async (app: OAuthApp, token: string) => {
  const response = await fetch(
    `${GITHUB_API}/applications/${encodeURIComponent(app.clientId)}/token`,
    {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${app.clientId}:${Redacted.value(app.clientSecret)}`)}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "warmbuild",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({ access_token: token }),
    },
  );
  if (response.status === 404 || response.status === 422) return false;
  if (!response.ok) throw new Error(`token check ${response.status}`);
  return true;
};

export const fetchOrgRole = async (
  token: string,
  org: string,
): Promise<"admin" | "member" | undefined> => {
  const response = await fetch(`${GITHUB_API}/user/memberships/orgs/${encodeURIComponent(org)}`, {
    headers: githubHeaders(token),
  });
  if (response.status === 404 || response.status === 403) return undefined;
  if (!response.ok) throw new Error(`org membership ${response.status}`);
  const body = (await response.json()) as { state: string; role: string };
  if (body.state !== "active") return undefined;
  return body.role === "admin" ? "admin" : "member";
};
