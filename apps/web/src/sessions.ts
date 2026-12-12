import { signJson, verifyJson } from "@warmbuild/backend/crypto";
import type { UserClaims } from "@warmbuild/api";

export const SESSION_DAYS = 7;

// Dashboard sessions. The key is derived from the shared secret with a purpose prefix, so a
// cache session token is never a valid dashboard session and the other way round.
const key = (secret: string) => `web-session:${secret}`;

export const signSession = (secret: string, claims: UserClaims) =>
  signJson(key(secret), { ...claims, exp: Date.now() + SESSION_DAYS * 86_400_000 });

export const verifySession = async (
  secret: string,
  token: string,
): Promise<UserClaims | undefined> => {
  const value = (await verifyJson(key(secret), token)) as
    | (UserClaims & { exp: number })
    | undefined;
  if (!value || typeof value.exp !== "number" || value.exp < Date.now()) return undefined;
  return { userId: value.userId, login: value.login, isAdmin: value.isAdmin };
};

const stateKey = (secret: string) => `oauth-state:${secret}`;

export const signState = (secret: string, state: { nonce: string; next: string }) =>
  signJson(stateKey(secret), { ...state, exp: Date.now() + 10 * 60_000 });

export const verifyState = async (secret: string, token: string) => {
  const value = (await verifyJson(stateKey(secret), token)) as
    | { nonce: string; next: string; exp: number }
    | undefined;
  return value && value.exp >= Date.now() ? value : undefined;
};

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

// A hint the static landing page can read to show "Dashboard" instead of "Sign in". It carries no
// credential (always "1"); the page confirms the session with /api/me before trusting it.
export const SIGNED_IN_HINT = "wb_signed_in";

export const readCookie = (request: Request, name: string) =>
  cookieOf(request.headers.get("cookie") ?? undefined, name);

export const cookieOf = (header: string | undefined, name: string) => {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
};

// The invite link a browser came through (/r/<code>), carried across GitHub sign-in and the App
// install. Signed with its own purpose prefix; it grants nothing until a redemption checks the link.
export const INVITE_COOKIE = "wb_invite";
export const INVITE_DAYS = 7;
const inviteKey = (secret: string) => `invite-link:${secret}`;

export const signInvite = (secret: string, invite: { code: string; visitedAt: number }) =>
  signJson(inviteKey(secret), { ...invite, exp: invite.visitedAt + INVITE_DAYS * 86_400_000 });

export const verifyInvite = async (secret: string, token: string | undefined) => {
  if (!token) return undefined;
  const value = (await verifyJson(inviteKey(secret), token)) as
    | { code: string; visitedAt: number; exp: number }
    | undefined;
  return value && typeof value.code === "string" && value.exp >= Date.now()
    ? { code: value.code, visitedAt: value.visitedAt }
    : undefined;
};
