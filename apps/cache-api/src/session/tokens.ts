import { type SessionClaims } from "@warmbuild/api";
import { signJson, verifyJson } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { CacheConfig } from "../config.ts";

const PREFIX = "wbs1.";
const MIN_SECRET_LENGTH = 32;

// Mirrors `SessionClaims` from `@warmbuild/api`; the type of `isSignedClaims` keeps them in step.
const SignedClaims = Schema.Struct({
  tenantId: Schema.String,
  tenant: Schema.String,
  subject: Schema.String,
  repository: Schema.String,
  ref: Schema.String,
  build: Schema.String,
  canWrite: Schema.Boolean,
  expiresAt: Schema.Number,
  event: Schema.optionalKey(Schema.String),
  pool: Schema.optionalKey(Schema.Literals(["open-source", "standard"])),
  repositories: Schema.optionalKey(Schema.Array(Schema.String)),
});
const isSignedClaims: (value: unknown) => value is SessionClaims = Schema.is(SignedClaims);

const unexpired = (claims: unknown): SessionClaims | undefined =>
  isSignedClaims(claims) && claims.expiresAt >= Date.now() ? claims : undefined;

export class Sessions extends Context.Service<
  Sessions,
  {
    readonly sign: (claims: SessionClaims) => Effect.Effect<string>;
    readonly verify: (token: string) => Effect.Effect<SessionClaims | undefined>;
  }
>()("warmbuild/Sessions") {
  static readonly layer = Layer.effect(
    Sessions,
    Effect.gen(function* () {
      const { sessionSecret } = yield* CacheConfig;
      if (Redacted.value(sessionSecret).length < MIN_SECRET_LENGTH)
        return yield* Effect.die(
          new Error(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters`),
        );
      return {
        sign: (claims) =>
          Effect.promise(() => signJson(Redacted.value(sessionSecret), claims)).pipe(
            Effect.map((token) => PREFIX + token),
          ),
        verify: (token) =>
          token.startsWith(PREFIX)
            ? Effect.promise(() =>
                verifyJson(Redacted.value(sessionSecret), token.slice(PREFIX.length)),
              ).pipe(Effect.map(unexpired))
            : Effect.succeed(undefined),
      };
    }),
  );
}
