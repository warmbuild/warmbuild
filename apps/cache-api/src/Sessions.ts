import { type SessionClaims } from "@warmbuild/api";
import { signJson, verifyJson } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer } from "effect";
import { WorkerEnv } from "./env.ts";

const PREFIX = "wbs1.";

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
      const { SESSION_SECRET: secret } = yield* WorkerEnv;
      if (!secret || secret.length < 32)
        return yield* Effect.die(new Error("SESSION_SECRET must be at least 32 characters"));
      return {
        sign: (claims) =>
          Effect.promise(() => signJson(secret, claims)).pipe(Effect.map((t) => PREFIX + t)),
        verify: (token) =>
          Effect.promise(async () => {
            if (!token.startsWith(PREFIX)) return undefined;
            const claims = (await verifyJson(secret, token.slice(PREFIX.length))) as
              | SessionClaims
              | undefined;
            if (!claims || typeof claims.expiresAt !== "number" || claims.expiresAt < Date.now())
              return undefined;
            return claims;
          }),
      };
    }),
  );
}
