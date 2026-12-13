import { fromBase64url } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { CacheConfig } from "../config.ts";

export const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";

export const OidcClaims = Schema.Struct({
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
export type OidcClaims = typeof OidcClaims.Type;

export class InvalidOidcToken extends Schema.TaggedError<InvalidOidcToken>()("InvalidOidcToken", {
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

export class JwksSource extends Context.Service<
  JwksSource,
  { readonly fetch: Effect.Effect<ReadonlyArray<Jwk>, InvalidOidcToken> }
>()("warmbuild/JwksSource") {
  static readonly github = Layer.effect(
    JwksSource,
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      return {
        fetch: client.get(`${GITHUB_ISSUER}/.well-known/jwks`).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(JwkSet)),
          Effect.map((set) => set.keys),
          Effect.mapError(
            (cause) => new InvalidOidcToken({ reason: `jwks unavailable: ${String(cause)}` }),
          ),
        ),
      };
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

const splitToken = (token: string) => {
  const [header, payload, signature, ...rest] = token.split(".");
  if (header === undefined || payload === undefined || signature === undefined || rest.length > 0)
    return Effect.fail(malformed());
  return Effect.succeed({ header, payload, signature });
};

const parseToken = (token: string) =>
  Effect.gen(function* () {
    const segments = yield* splitToken(token);
    const header = yield* base64urlText(segments.header).pipe(
      Effect.flatMap(decodeHeader),
      Effect.mapError(malformed),
    );
    const payload = yield* base64urlText(segments.payload).pipe(
      Effect.flatMap(decodePayload),
      Effect.mapError(malformed),
    );
    const signature = yield* base64urlBytes(segments.signature);
    const signed = `${segments.header}.${segments.payload}`;
    return { header, payload, signature, signed };
  });

const JWKS_TTL = 60 * 60 * 1000;
const JWKS_MIN_REFRESH = 60 * 1000;
const CLOCK_SKEW = 60;

interface ExpectedClaims {
  readonly issuer: string;
  readonly audience: string;
}

const claimProblem = (claims: OidcClaims, expected: ExpectedClaims, nowSeconds: number) => {
  if (claims.iss !== expected.issuer) return "wrong issuer";
  const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
  if (!audiences.includes(expected.audience)) return "wrong audience";
  if (claims.exp + CLOCK_SKEW < nowSeconds) return "expired";
  if (claims.nbf !== undefined && claims.nbf - CLOCK_SKEW > nowSeconds) return "not yet valid";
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
        let keys: { at: number; byKid: Map<string, CryptoKey> } | undefined;

        const refresh = Effect.gen(function* () {
          const jwks = yield* source.fetch;
          const byKid = new Map<string, CryptoKey>();
          for (const jwk of jwks) {
            if (jwk.kty !== "RSA" || !jwk.kid) continue;
            byKid.set(jwk.kid, yield* importJwk(jwk));
          }
          keys = { at: Date.now(), byKid };
          return byKid;
        });

        const keyFor = (kid: string) =>
          Effect.gen(function* () {
            const now = Date.now();
            let byKid = keys && now - keys.at < JWKS_TTL ? keys.byKid : yield* refresh;
            if (!byKid.has(kid) && keys && now - keys.at > JWKS_MIN_REFRESH) byKid = yield* refresh;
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
