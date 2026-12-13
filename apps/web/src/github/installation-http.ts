import {
  appJwt,
  githubHeaders,
  importAppKey,
  installationToken,
} from "@warmbuild/backend/github-app";
import { Redacted } from "effect";
import { GITHUB_API } from "./requests.ts";

export interface GitHubAppCredentials {
  readonly appId: string;
  readonly privateKey: Redacted.Redacted;
}

// GitHub's installation tokens last an hour.
const INSTALLATION_TOKEN_REUSE_MS = 50 * 60_000;

export type InstallationHttp = ReturnType<typeof installationHttp>;

export const installationHttp = (options: GitHubAppCredentials) => {
  let key: Promise<CryptoKey> | undefined;
  const tokens = new Map<string, { readonly token: string; readonly until: number }>();

  const tokenFor = async (installationId: string) => {
    const hit = tokens.get(installationId);
    if (hit && hit.until > Date.now()) return hit.token;
    key ??= importAppKey(Redacted.value(options.privateKey));
    const token = await installationToken(options.appId, await key, installationId);
    tokens.set(installationId, { token, until: Date.now() + INSTALLATION_TOKEN_REUSE_MS });
    return token;
  };

  const appToken = async () => {
    key ??= importAppKey(Redacted.value(options.privateKey));
    return appJwt(options.appId, await key);
  };

  const request = async (installationId: string, path: string) =>
    fetch(`${GITHUB_API}${path}`, {
      headers: githubHeaders(await tokenFor(installationId)),
    });

  const send = async (
    installationId: string,
    method: "PUT" | "POST",
    path: string,
    body: unknown,
  ) =>
    fetch(`${GITHUB_API}${path}`, {
      method,
      headers: {
        ...githubHeaders(await tokenFor(installationId)),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  const readRaw = async (installationId: string, path: string) => {
    const token = await tokenFor(installationId);
    const headers = { ...githubHeaders(token), accept: "application/vnd.github.raw+json" };
    const response = await fetch(`${GITHUB_API}${path}`, { headers });
    if (!response.ok) throw new Error(`GitHub contents ${response.status}`);
    return response.text();
  };

  const asApp = async (path: string) =>
    fetch(`${GITHUB_API}${path}`, { headers: githubHeaders(await appToken()) });

  return { request, send, readRaw, asApp };
};
