import { CSRF_HEADER, CurrentUser, Forbidden, NotFound, SignedOut, UserAuth } from "@warmbuild/api";
import type { UserClaims } from "@warmbuild/api";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { WebConfig } from "./config.ts";
import { verifySession } from "./sessions.ts";
import type { Store } from "./store/store.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export const DAY_MS = 86_400_000;

export const storeDown = Effect.die;

export const UserAuthLive = Layer.effect(
  UserAuth,
  Effect.gen(function* () {
    const { sessionSecret } = yield* WebConfig;
    return UserAuth.of({
      cookie: (httpEffect, { credential }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] !== "1") {
            return yield* new Forbidden({ message: `missing ${CSRF_HEADER} header` });
          }
          const claims = yield* verifySession(sessionSecret, Redacted.value(credential));
          if (Option.isNone(claims)) return yield* new SignedOut();
          return yield* Effect.provideService(httpEffect, CurrentUser, claims.value);
        }),
    });
  }),
);

export const tenantFor = (store: Store["Service"], user: UserClaims, tenantId: string) =>
  Effect.gen(function* () {
    const access = yield* store.access(user, tenantId).pipe(Effect.catch(storeDown));
    if (Option.isNone(access)) return yield* new NotFound({ message: "no such tenant" });
    return access.value;
  });

export const requireTenantAdmin = (role: "admin" | "member", what: string) =>
  role === "admin"
    ? Effect.void
    : Effect.fail(new Forbidden({ message: `only an admin of the account can ${what}` }));

export const requireAdmin = Effect.gen(function* () {
  const user = yield* CurrentUser;
  if (!user.isAdmin) return yield* new Forbidden({ message: "admins only" });
  return user;
});
