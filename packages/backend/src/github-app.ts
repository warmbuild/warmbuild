import { Effect, Schema } from "effect";
import { type HttpClient, HttpClientResponse } from "effect/http";
import { base64url } from "./crypto.ts";

// GitHub hands out PKCS#1 keys ("BEGIN RSA PRIVATE KEY"); WebCrypto imports PKCS#8 only, so a
// PKCS#1 key is wrapped in the PKCS#8 envelope for rsaEncryption.
const derLength = (n: number): Array<number> =>
  n < 0x80
    ? [n]
    : n < 0x100
      ? [0x81, n]
      : n < 0x10000
        ? [0x82, n >> 8, n & 0xff]
        : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff];

const pkcs1ToPkcs8 = (pkcs1: Uint8Array): Uint8Array => {
  const algorithm = [
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ];
  const octet = [0x04, ...derLength(pkcs1.length)];
  const body = [0x02, 0x01, 0x00, ...algorithm, ...octet];
  const total = body.length + pkcs1.length;
  const out = new Uint8Array([0x30, ...derLength(total), ...body, ...pkcs1]);
  return out;
};

const pemBody = (pem: string) => {
  const b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export const importAppKey = (pem: string): Promise<CryptoKey> => {
  const der = pem.includes("BEGIN RSA PRIVATE KEY") ? pkcs1ToPkcs8(pemBody(pem)) : pemBody(pem);
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
};

export const appJwt = async (appId: string, key: CryptoKey): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId }));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64url(new Uint8Array(sig))}`;
};

export const githubHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "user-agent": "warmbuild",
  "x-github-api-version": "2022-11-28",
});

export class InstallationTokenError extends Schema.TaggedError<InstallationTokenError>()(
  "InstallationTokenError",
  { message: Schema.String },
) {}

const InstallationTokenJson = Schema.Struct({ token: Schema.String });

const accessTokensUrl = (installationId: string) =>
  `https://api.github.com/app/installations/${installationId}/access_tokens`;

export const installationToken = (
  client: HttpClient.HttpClient,
  appId: string,
  key: CryptoKey,
  installationId: string,
) =>
  Effect.gen(function* () {
    const jwt = yield* Effect.tryPromise(() => appJwt(appId, key));
    const response = yield* client.post(accessTokensUrl(installationId), {
      headers: githubHeaders(jwt),
    });
    return yield* HttpClientResponse.matchStatus(response, {
      "2xx": (ok) =>
        Effect.map(
          HttpClientResponse.schemaBodyJson(InstallationTokenJson)(ok),
          (body) => body.token,
        ),
      orElse: (refused) =>
        Effect.fail(
          new InstallationTokenError({ message: `installation token ${refused.status}` }),
        ),
    });
  });
