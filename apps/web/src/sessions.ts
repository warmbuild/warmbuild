import { signJson, verifyJson } from "@warmbuild/backend/crypto";
import type { UserClaims } from "@warmbuild/api";
import { Effect, Option, Redacted, Schema } from "effect";

export const SESSION_DAYS = 7;
export const DAY_MS = 86_400_000;
export const DAY_SECONDS = 86_400;
const STATE_MS = 10 * 60_000;

type Secret = Redacted.Redacted;

// The purpose prefix keeps a cache session token from ever being a valid dashboard session, and
// each kind of token here from being any other kind.
type Purpose = "web-session" | "oauth-state" | "invite-link";

const sign = (purpose: Purpose, secret: Secret, value: object) =>
  Effect.promise(() => signJson(`${purpose}:${Redacted.value(secret)}`, value));

const verify = <A>(
  purpose: Purpose,
  secret: Secret,
  token: string,
  schema: Schema.ConstraintDecoder<A>,
) =>
  Effect.promise(() => verifyJson(`${purpose}:${Redacted.value(secret)}`, token)).pipe(
    Effect.map(Schema.decodeUnknownOption(schema)),
  );

const unexpired = <A extends { readonly exp: number }>(value: Option.Option<A>) =>
  Option.filter(value, (claims) => claims.exp >= Date.now());

const SessionToken = Schema.Struct({
  userId: Schema.String,
  login: Schema.String,
  isAdmin: Schema.Boolean,
  exp: Schema.Number,
});

export const signSession = (secret: Secret, claims: UserClaims) =>
  sign("web-session", secret, { ...claims, exp: Date.now() + SESSION_DAYS * DAY_MS });

export const verifySession = (secret: Secret, token: string) =>
  verify("web-session", secret, token, SessionToken).pipe(
    Effect.map((session) =>
      unexpired(session).pipe(
        Option.map(({ userId, login, isAdmin }): UserClaims => ({ userId, login, isAdmin })),
      ),
    ),
  );

const StateToken = Schema.Struct({ nonce: Schema.String, next: Schema.String, exp: Schema.Number });

export const signState = (secret: Secret, state: { nonce: string; next: string }) =>
  sign("oauth-state", secret, { ...state, exp: Date.now() + STATE_MS });

export const verifyState = (secret: Secret, token: string) =>
  verify("oauth-state", secret, token, StateToken).pipe(Effect.map(unexpired));

export const cookie = (
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean; path?: string; script?: boolean },
) =>
  [
    `${name}=${value}`,
    `Path=${options.path ?? "/"}`,
    `Max-Age=${options.maxAge}`,
    ...(options.script ? [] : ["HttpOnly"]),
    "SameSite=Lax",
    ...(options.secure ? ["Secure"] : []),
  ].join("; ");

// Carries no credential: the page confirms the session with /api/me before trusting it.
export const SIGNED_IN_HINT = "wb_signed_in";

export const readCookie = (request: Request, name: string) =>
  cookieOf(request.headers.get("cookie") ?? undefined, name);

export const cookieOf = (header: string | undefined, name: string) => {
  for (const part of (header ?? "").split(";")) {
    const [key, ...valueParts] = part.trim().split("=");
    if (key === name) return valueParts.join("=");
  }
  return undefined;
};

export const INVITE_COOKIE = "wb_invite";
export const INVITE_DAYS = 7;

const InviteToken = Schema.Struct({
  code: Schema.String,
  visitedAt: Schema.Number,
  exp: Schema.Number,
});

export interface InviteVisit {
  readonly code: string;
  readonly visitedAt: number;
}

export const signInvite = (secret: Secret, invite: InviteVisit) =>
  sign("invite-link", secret, { ...invite, exp: invite.visitedAt + INVITE_DAYS * DAY_MS });

export const verifyInvite = (secret: Secret, token: string | undefined) =>
  token
    ? verify("invite-link", secret, token, InviteToken).pipe(
        Effect.map((invite) =>
          unexpired(invite).pipe(
            Option.map(({ code, visitedAt }): InviteVisit => ({ code, visitedAt })),
          ),
        ),
      )
    : Effect.succeedNone;
