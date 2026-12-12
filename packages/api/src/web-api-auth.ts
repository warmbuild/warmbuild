import { Context } from "effect";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";
import { Forbidden, SignedOut } from "./web-api-errors.ts";

export interface UserClaims {
  readonly userId: string;
  readonly login: string;
  readonly isAdmin: boolean;
}

export class CurrentUser extends Context.Service<CurrentUser, UserClaims>()(
  "warmbuild/CurrentUser",
) {}

export const SESSION_COOKIE = "wb_session";
// Sent by the dashboard on every request that changes something; a cross-site form cannot set it.
export const CSRF_HEADER = "x-warmbuild";

// The browser sends the cookie by itself, so the client needs no middleware of its own.
export class UserAuth extends HttpApiMiddleware.Service<UserAuth, { provides: CurrentUser }>()(
  "warmbuild/UserAuth",
  {
    requiredForClient: false,
    security: { cookie: HttpApiSecurity.apiKey({ key: SESSION_COOKIE, in: "cookie" }) },
    error: [SignedOut, Forbidden],
  },
) {}
