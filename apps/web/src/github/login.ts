import { SESSION_COOKIE } from "@warmbuild/api";
import { randomToken } from "@warmbuild/backend/crypto";
import { recordEvent, visitOf } from "@warmbuild/backend/events";
import { Effect } from "effect";
import { auditAutoApproved } from "../approval-audit.ts";
import type { Env } from "../env.ts";
import { GitHub } from "./github.ts";
import { membershipsOf } from "./memberships.ts";
import { attachInvite } from "../invite-links/claims.ts";
import { DASHBOARD, NEXT_BASE, type Run, safeNext } from "../routes.ts";
import { page, redirect, SIGN_IN_AGAIN } from "../server-page.ts";
import {
  cookie,
  INVITE_COOKIE,
  readCookie,
  SESSION_DAYS,
  SIGNED_IN_HINT,
  signSession,
  signState,
  verifyInvite,
  verifyState,
} from "../sessions.ts";
import { Store } from "../store/store.ts";

const STATE_COOKIE = "wb_oauth";
const STATE_COOKIE_SECONDS = 600;
const STATE_NONCE_BYTES = 18;
const DAY_SECONDS = 86_400;

type InviteCookie = Awaited<ReturnType<typeof verifyInvite>>;

export const startLogin = async (env: Env, request: Request) => {
  if (!env.GITHUB_CLIENT_ID)
    return page(
      503,
      "Sign-in is not set up yet",
      "The GitHub App for this stage is not configured.",
    );
  const url = new URL(request.url);
  const nonce = randomToken("", STATE_NONCE_BYTES);
  const state = await signState(env.SESSION_SECRET, {
    nonce,
    next: safeNext(url.searchParams.get("next")),
  });
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", `${env.PUBLIC_URL}/auth/github/callback`);
  authorize.searchParams.set("state", state);
  return redirect(authorize.toString(), [
    cookie(STATE_COOKIE, nonce, {
      maxAge: STATE_COOKIE_SECONDS,
      secure: env.PUBLIC_URL.startsWith("https:"),
      path: "/auth",
    }),
  ]);
};

const signInWithGitHub = (
  env: Env,
  request: Request,
  code: string,
  invite: InviteCookie,
  installedId: string | null,
) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const store = yield* Store;
    const token = yield* github.exchangeCode(code, `${env.PUBLIC_URL}/auth/github/callback`);
    const user = yield* github.user(token);
    const memberships = yield* membershipsOf(token);
    const signedIn = yield* store.signIn(user, memberships);
    yield* auditAutoApproved(env, signedIn.tenants);
    recordEvent(env.EVENTS, {
      name: "sign_in",
      detail: signedIn.newUser ? "new" : "returning",
      country: visitOf(request).country,
    });
    const redeemed = invite
      ? yield* attachInvite(user.id, memberships, invite, installedId).pipe(
          Effect.orElseSucceed(() => false),
        )
      : false;
    return { user, redeemed };
  });

export const finishLogin = async (env: Env, request: Request, run: Run) => {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = await verifyState(env.SESSION_SECRET, url.searchParams.get("state") ?? "");
  if (!code || !state || state.nonce !== readCookie(request, STATE_COOKIE)) {
    return page(400, "Sign-in expired", "That sign-in link is no longer valid.", SIGN_IN_AGAIN);
  }
  const secure = env.PUBLIC_URL.startsWith("https:");
  const invite = await verifyInvite(env.SESSION_SECRET, readCookie(request, INVITE_COOKIE));
  const installedId = new URL(state.next, NEXT_BASE).searchParams.get("installed") || null;
  try {
    const { user, redeemed } = await run(signInWithGitHub(env, request, code, invite, installedId));
    const session = await signSession(env.SESSION_SECRET, {
      userId: user.id,
      login: user.login,
      isAdmin: user.id === env.ADMIN_GITHUB_ID,
    });
    return redirect(state.next, [
      cookie(SESSION_COOKIE, session, { maxAge: SESSION_DAYS * DAY_SECONDS, secure }),
      cookie(SIGNED_IN_HINT, "1", { maxAge: SESSION_DAYS * DAY_SECONDS, secure, script: true }),
      cookie(STATE_COOKIE, "", { maxAge: 0, secure, path: "/auth" }),
      ...(redeemed ? [cookie(INVITE_COOKIE, "", { maxAge: 0, secure })] : []),
    ]);
  } catch {
    return page(502, "Sign-in failed", "GitHub did not complete the sign-in.", SIGN_IN_AGAIN);
  }
};

export const logout = (env: Env) => {
  const secure = env.PUBLIC_URL.startsWith("https:");
  return redirect("/", [
    cookie(SESSION_COOKIE, "", { maxAge: 0, secure }),
    cookie(SIGNED_IN_HINT, "", { maxAge: 0, secure, script: true }),
  ]);
};

// GitHub sends no user code after an install, and Warmbuild keeps no GitHub tokens, so the user
// signs in again: an installation is linked to a user only when GitHub lists it in that user's
// /user/installations.
export const setup = (request: Request) => {
  const id = new URL(request.url).searchParams.get("installation_id") ?? "";
  const next = `${DASHBOARD}?installed=${encodeURIComponent(id.replace(/[^0-9]/g, ""))}`;
  return redirect(`/auth/github/login?next=${encodeURIComponent(next)}`);
};
