import { CSRF_HEADER, CurrentUser, Forbidden, NotFound, SignedOut, UserAuth } from "@warmbuild/api";
import type { UserClaims } from "@warmbuild/api";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { WebEnv } from "./env.ts";
import { verifySession } from "./sessions.ts";
import type { Store } from "./store/store.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export const DAY_MS = 86_400_000;
export const DEFAULT_ACTION_REF = "warmbuild/action@v1";

export const storeDown = Effect.die;

export const actionRef = (env: { readonly ACTION_REF?: string }) =>
  env.ACTION_REF || DEFAULT_ACTION_REF;

export const UserAuthLive = Layer.effect(
  UserAuth,
  Effect.gen(function* () {
    const env = yield* WebEnv;
    return UserAuth.of({
      cookie: (httpEffect, { credential }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] !== "1") {
            return yield* new Forbidden({ message: `missing ${CSRF_HEADER} header` });
          }
          const claims = yield* Effect.promise(() =>
            verifySession(env.SESSION_SECRET, Redacted.value(credential)),
          );
          if (!claims) return yield* new SignedOut();
          return yield* Effect.provideService(httpEffect, CurrentUser, claims);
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
