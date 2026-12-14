import { Effect, Redacted } from "effect";
import { GitHubApp } from "../../src/github/github.ts";
import { fakeHttp, pathOf, type Reply, type Sent } from "./fake-http.ts";

export const INSTALLATION = "7";
export const TOKEN_PATH = `/app/installations/${INSTALLATION}/access_tokens`;

const pemOf = (der: ArrayBuffer) => {
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----`;
};

export const generateAppKey = async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  if (!("privateKey" in pair)) throw new TypeError("an RSA key comes as a pair");
  const der = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  if (!(der instanceof ArrayBuffer)) throw new TypeError("a PKCS#8 export is bytes");
  return Redacted.make(pemOf(der));
};

const issuingTokens = (route: (sent: Sent) => Reply) => (sent: Sent) =>
  pathOf(sent) === TOKEN_PATH
    ? { status: 201, json: { token: "installation-token" } }
    : route(sent);

export const appSession = (
  privateKey: Redacted.Redacted,
  route: (sent: Sent) => Reply,
  options: { readonly issueTokens?: boolean } = {},
) => {
  const http = fakeHttp(options.issueTokens === false ? route : issuingTokens(route));
  const run = <A, E>(use: (app: GitHubApp["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      Effect.flatMap(GitHubApp, use).pipe(
        Effect.provide(GitHubApp.live({ appId: "123", privateKey })),
        Effect.provide(http.layer),
      ),
    );
  const fails = <A, E>(use: (app: GitHubApp["Service"]) => Effect.Effect<A, E>) =>
    run((app) => Effect.flip(use(app)));
  return { run, fails, sent: http.sent };
};
