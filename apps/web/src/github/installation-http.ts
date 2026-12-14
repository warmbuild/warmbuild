import {
  appJwt,
  githubHeaders,
  importAppKey,
  installationToken,
} from "@warmbuild/backend/github-app";
import { Clock, Effect, Redacted } from "effect";
import { type HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { asGitHubError, type GitHubError, unexpectedStatus } from "./github-error.ts";
import { GITHUB_API } from "./requests.ts";

export interface GitHubAppCredentials {
  readonly appId: string;
  readonly privateKey: Redacted.Redacted;
}

// GitHub's installation tokens last an hour.
const INSTALLATION_TOKEN_REUSE_MS = 50 * 60_000;

const RAW_CONTENTS = "application/vnd.github.raw+json";

type Reply = Effect.Effect<HttpClientResponse.HttpClientResponse, GitHubError>;

export interface InstallationHttp {
  readonly get: (installationId: string, path: string) => Reply;
  readonly send: (
    installationId: string,
    method: "PUT" | "POST",
    path: string,
    body: unknown,
  ) => Reply;
  readonly readRaw: (installationId: string, path: string) => Effect.Effect<string, GitHubError>;
  readonly asApp: (path: string) => Reply;
}

export const installationHttp = (client: HttpClient.HttpClient, options: GitHubAppCredentials) =>
  Effect.gen(function* () {
    const key = yield* Effect.cached(
      Effect.tryPromise(() => importAppKey(Redacted.value(options.privateKey))),
    );
    const tokens = new Map<string, { readonly token: string; readonly until: number }>();

    const tokenFor = (installationId: string) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const hit = tokens.get(installationId);
        if (hit && hit.until > now) return hit.token;
        const token = yield* installationToken(client, options.appId, yield* key, installationId);
        tokens.set(installationId, { token, until: now + INSTALLATION_TOKEN_REUSE_MS });
        return token;
      });

    const appToken = Effect.flatMap(key, (appKey) =>
      Effect.tryPromise(() => appJwt(options.appId, appKey)),
    );

    const asInstallation = (
      installationId: string,
      request: (headers: Record<string, string>) => HttpClientRequest.HttpClientRequest,
    ): Reply =>
      tokenFor(installationId).pipe(
        Effect.flatMap((token) => client.execute(request(githubHeaders(token)))),
        Effect.mapError(asGitHubError),
      );

    const http: InstallationHttp = {
      get: (installationId, path) =>
        asInstallation(installationId, (headers) =>
          HttpClientRequest.get(`${GITHUB_API}${path}`, { headers }),
        ),
      send: (installationId, method, path, body) =>
        asInstallation(installationId, (headers) =>
          HttpClientRequest.make(method)(`${GITHUB_API}${path}`, { headers }).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        ),
      readRaw: (installationId, path) =>
        asInstallation(installationId, (headers) =>
          HttpClientRequest.get(`${GITHUB_API}${path}`, {
            headers: { ...headers, accept: RAW_CONTENTS },
          }),
        ).pipe(
          Effect.flatMap(
            HttpClientResponse.matchStatus({
              "2xx": (ok) => Effect.mapError(ok.text, asGitHubError),
              orElse: unexpectedStatus("GitHub contents"),
            }),
          ),
        ),
      asApp: (path) =>
        appToken.pipe(
          Effect.flatMap((jwt) =>
            client.execute(
              HttpClientRequest.get(`${GITHUB_API}${path}`, { headers: githubHeaders(jwt) }),
            ),
          ),
          Effect.mapError(asGitHubError),
        ),
    };
    return http;
  });
