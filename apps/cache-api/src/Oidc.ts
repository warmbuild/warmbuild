import { fromBase64url } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer, Schema } from "effect";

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

export interface Jwk {
  readonly kid?: string;
  readonly kty: string;
  readonly n?: string;
  readonly e?: string;
  readonly alg?: string;
}

// Where signing keys come from. Live: GitHub's JWKS endpoint; tests use their own keys.
export class JwksSource extends Context.Service<
  JwksSource,
  { readonly fetch: Effect.Effect<ReadonlyArray<Jwk>, InvalidOidcToken> }
>()("warmbuild/JwksSource") {
  static readonly github = Layer.succeed(JwksSource, {
    fetch: Effect.tryPromise({
      try: async () => {
        const response = await fetch(`${GITHUB_ISSUER}/.well-known/jwks`);
        if (!response.ok) throw new Error(`JWKS ${response.status}`);
        return ((await response.json()) as { keys: ReadonlyArray<Jwk> }).keys;
      },
      catch: (e) => new InvalidOidcToken({ reason: `jwks unavailable: ${String(e)}` }),
    }),
  });
}

const JWKS_TTL = 60 * 60 * 1000;
const JWKS_MIN_REFRESH = 60 * 1000;
const CLOCK_SKEW = 60;

export class Oidc extends Context.Service<
  Oidc,
  { readonly verify: (token: string) => Effect.Effect<OidcClaims, InvalidOidcToken> }
>()("warmbuild/Oidc") {
  static readonly layer = (options: { readonly issuer: string; readonly audience: string }) =>
    Layer.effect(
      Oidc,
      Effect.gen(function* () {
        const source = yield* JwksSource;
        let keys: { at: number; byKid: Map<string, CryptoKey> } | undefined;

        const refresh = Effect.gen(function* () {
          const jwks = yield* source.fetch;
          const byKid = new Map<string, CryptoKey>();
          for (const jwk of jwks) {
            if (jwk.kty !== "RSA" || !jwk.kid) continue;
            const key = yield* Effect.promise(() =>
              crypto.subtle.importKey(
                "jwk",
                jwk as JsonWebKey,
                { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
                false,
                ["verify"],
              ),
            );
            byKid.set(jwk.kid, key);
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

        const decodeClaims = Schema.decodeUnknownEffect(OidcClaims);
        const utf8 = new TextEncoder();

        return {
          verify: (token) =>
            Effect.gen(function* () {
              const parts = token.split(".");
              if (parts.length !== 3) return yield* new InvalidOidcToken({ reason: "malformed" });
              const [h, p, s] = parts as [string, string, string];
              const parsed = yield* Effect.try({
                try: () => ({
                  header: JSON.parse(new TextDecoder().decode(fromBase64url(h))) as {
                    alg?: string;
                    kid?: string;
                  },
                  payload: JSON.parse(new TextDecoder().decode(fromBase64url(p))) as unknown,
                  signature: fromBase64url(s),
                }),
                catch: () => new InvalidOidcToken({ reason: "malformed" }),
              });
              if (parsed.header.alg !== "RS256" || !parsed.header.kid) {
                return yield* new InvalidOidcToken({ reason: "unsupported algorithm" });
              }
              const key = yield* keyFor(parsed.header.kid);
              const ok = yield* Effect.promise(() =>
                crypto.subtle.verify(
                  "RSASSA-PKCS1-v1_5",
                  key,
                  parsed.signature,
                  utf8.encode(`${h}.${p}`),
                ),
              );
              if (!ok) return yield* new InvalidOidcToken({ reason: "bad signature" });
              const claims = yield* decodeClaims(parsed.payload).pipe(
                Effect.mapError(() => new InvalidOidcToken({ reason: "missing claims" })),
              );
              const now = Date.now() / 1000;
              if (claims.iss !== options.issuer)
                return yield* new InvalidOidcToken({ reason: "wrong issuer" });
              const aud = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
              if (!aud.includes(options.audience))
                return yield* new InvalidOidcToken({ reason: "wrong audience" });
              if (claims.exp + CLOCK_SKEW < now)
                return yield* new InvalidOidcToken({ reason: "expired" });
              if (claims.nbf !== undefined && claims.nbf - CLOCK_SKEW > now) {
                return yield* new InvalidOidcToken({ reason: "not yet valid" });
              }
              return claims;
            }),
        };
      }),
    );
}
