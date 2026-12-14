import { fromBase64url } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { CacheConfig } from "../config.ts";

export const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";

const OidcClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  exp: Schema.Number,
  nbf: Schema.optional(Schema.Number),
  sub: Schema.String,
  repository: Schema.String,
  repository_owner: Schema.String,
  repository_owner_id: Schema.String,
  ref: Schema.String,
  event_name: Schema.String,
  run_id: Schema.String,
  run_attempt: Schema.String,
  // `public`, `internal` or `private`. Optional so a token without it still verifies; it then
  // counts as private.
  repository_visibility: Schema.optional(Schema.String),
});
type OidcClaims = typeof OidcClaims.Type;

class InvalidOidcToken extends Schema.TaggedError<InvalidOidcToken>()("InvalidOidcToken", {
  reason: Schema.String,
}) {}

export const Jwk = Schema.Struct({
  kid: Schema.optionalKey(Schema.String),
  kty: Schema.String,
  n: Schema.optionalKey(Schema.String),
  e: Schema.optionalKey(Schema.String),
  alg: Schema.optionalKey(Schema.String),
});
export type Jwk = typeof Jwk.Type;

const JwkSet = Schema.Struct({ keys: Schema.Array(Jwk) });

const githubJwks = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const response = yield* client.get(`${GITHUB_ISSUER}/.well-known/jwks`);
    const set = yield* HttpClientResponse.schemaBodyJson(JwkSet)(response);
    return set.keys;
  }).pipe(
    Effect.mapError(
      (cause) => new InvalidOidcToken({ reason: `jwks unavailable: ${String(cause)}` }),
    ),
  );

export class JwksSource extends Context.Service<
  JwksSource,
  { readonly fetch: Effect.Effect<ReadonlyArray<Jwk>, InvalidOidcToken> }
>()("warmbuild/JwksSource") {
  static readonly github = Layer.effect(
    JwksSource,
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      return { fetch: githubJwks(client) };
    }),
  );
}

const JwtHeader = Schema.fromJsonString(
  Schema.Struct({ alg: Schema.optional(Schema.String), kid: Schema.optional(Schema.String) }),
);
const JsonValue = Schema.fromJsonString(Schema.Unknown);
const decodeHeader = Schema.decodeUnknownEffect(JwtHeader);
const decodePayload = Schema.decodeUnknownEffect(JsonValue);
const decodeClaims = Schema.decodeUnknownEffect(OidcClaims);

const malformed = () => new InvalidOidcToken({ reason: "malformed" });

const base64urlBytes = (segment: string) =>
  Effect.try({ try: () => fromBase64url(segment), catch: malformed });

const base64urlText = (segment: string) =>
  Effect.map(base64urlBytes(segment), (bytes) => new TextDecoder().decode(bytes));

const headerOf = (segment: string) =>
  Effect.gen(function* () {
    const text = yield* base64urlText(segment);
    return yield* decodeHeader(text);
  }).pipe(Effect.mapError(malformed));

const payloadOf = (segment: string) =>
  Effect.gen(function* () {
    const text = yield* base64urlText(segment);
    return yield* decodePayload(text);
  }).pipe(Effect.mapError(malformed));

const splitToken = (token: string) => {
  const [header, payload, signature, ...rest] = token.split(".");
  if (header === undefined || payload === undefined || signature === undefined || rest.length > 0)
    return Effect.fail(malformed());
  return Effect.succeed({ header, payload, signature });
};

const parseToken = (token: string) =>
  Effect.gen(function* () {
    const segments = yield* splitToken(token);
    const header = yield* headerOf(segments.header);
    const payload = yield* payloadOf(segments.payload);
    const signature = yield* base64urlBytes(segments.signature);
    const signed = `${segments.header}.${segments.payload}`;
    return { header, payload, signature, signed };
  });

const JWKS_TTL_MS = 60 * 60 * 1000;
// An unknown key id refetches the key set at most this often, so made-up ids cannot flood GitHub.
const JWKS_MIN_REFRESH_MS = 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

interface JwksCache {
  readonly at: number;
  readonly byKid: Map<string, CryptoKey>;
}

const isFresh = (cache: JwksCache | undefined, now: number): cache is JwksCache =>
  cache !== undefined && now - cache.at < JWKS_TTL_MS;

const mayRefetch = (cache: JwksCache | undefined, now: number) =>
  cache !== undefined && now - cache.at > JWKS_MIN_REFRESH_MS;

const isSigningKey = (jwk: Jwk): jwk is Jwk & { readonly kid: string } =>
  jwk.kty === "RSA" && Boolean(jwk.kid);

interface ExpectedClaims {
  readonly issuer: string;
  readonly audience: string;
}

const claimProblem = (claims: OidcClaims, expected: ExpectedClaims, nowSeconds: number) => {
  if (claims.iss !== expected.issuer) return "wrong issuer";
  const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
  if (!audiences.includes(expected.audience)) return "wrong audience";
  if (claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) return "expired";
  if (claims.nbf !== undefined && claims.nbf - CLOCK_SKEW_SECONDS > nowSeconds)
    return "not yet valid";
  return undefined;
};

const importJwk = (jwk: Jwk) =>
  Effect.promise(() =>
    crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "verify",
    ]),
  );

export class Oidc extends Context.Service<
  Oidc,
  { readonly verify: (token: string) => Effect.Effect<OidcClaims, InvalidOidcToken> }
>()("warmbuild/Oidc") {
  static readonly layer = (issuer: string) =>
    Layer.effect(
      Oidc,
      Effect.gen(function* () {
        const source = yield* JwksSource;
        const { oidcAudience } = yield* CacheConfig;
        const expected: ExpectedClaims = { issuer, audience: oidcAudience };
        const utf8 = new TextEncoder();
        let keys: JwksCache | undefined;

        const refresh = Effect.gen(function* () {
          const jwks = yield* source.fetch;
          const byKid = new Map<string, CryptoKey>();
          for (const jwk of jwks.filter(isSigningKey)) {
            byKid.set(jwk.kid, yield* importJwk(jwk));
          }
          keys = { at: Date.now(), byKid };
          return byKid;
        });

        const currentKeys = (now: number) =>
          Effect.gen(function* () {
            if (isFresh(keys, now)) return keys.byKid;
            return yield* refresh;
          });

        // Reads `keys` after `currentKeys`: a set fetched in this call is never refetched.
        const withKid = (known: Map<string, CryptoKey>, kid: string, now: number) =>
          Effect.gen(function* () {
            if (known.has(kid) || !mayRefetch(keys, now)) return known;
            return yield* refresh;
          });

        const keyFor = (kid: string) =>
          Effect.gen(function* () {
            const now = Date.now();
            const known = yield* currentKeys(now);
            const byKid = yield* withKid(known, kid, now);
            const key = byKid.get(kid);
            if (!key) return yield* new InvalidOidcToken({ reason: "unknown signing key" });
            return key;
          });

        const verify = (token: string) =>
          Effect.gen(function* () {
            const parsed = yield* parseToken(token);
            if (parsed.header.alg !== "RS256" || !parsed.header.kid) {
              return yield* new InvalidOidcToken({ reason: "unsupported algorithm" });
            }
            const key = yield* keyFor(parsed.header.kid);
            const ok = yield* Effect.promise(() =>
              crypto.subtle.verify(
                "RSASSA-PKCS1-v1_5",
                key,
                parsed.signature,
                utf8.encode(parsed.signed),
              ),
            );
            if (!ok) return yield* new InvalidOidcToken({ reason: "bad signature" });
            const claims = yield* decodeClaims(parsed.payload).pipe(
              Effect.mapError(() => new InvalidOidcToken({ reason: "missing claims" })),
            );
            const problem = claimProblem(claims, expected, Date.now() / 1000);
            if (problem) return yield* new InvalidOidcToken({ reason: problem });
            return claims;
          });

        return { verify };
      }),
    );
}
