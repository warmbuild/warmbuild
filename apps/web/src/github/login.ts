import { SESSION_COOKIE } from "@warmbuild/api";
import { randomToken } from "@warmbuild/backend/crypto";
import { visitOf } from "@warmbuild/backend/events";
import { Effect, Option } from "effect";
import { auditAutoApproved } from "../approval-audit.ts";
import { WebConfig, type WebConfigShape } from "../config.ts";
import { GitHub, type GitHubUser } from "./github.ts";
import { membershipsOf } from "./memberships.ts";
import { attachInvite } from "../invite-links/claims.ts";
import { ProductEvents } from "../product-events.ts";
import { DASHBOARD, NEXT_BASE, safeNext, searchParam, webRoute } from "../routes.ts";
import { page, redirect, SIGN_IN_AGAIN } from "../server-page.ts";
import {
  cookie,
  INVITE_COOKIE,
  type InviteVisit,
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
const CALLBACK_PATH = "/auth/github/callback";

const signInUnavailable = () =>
  page(503, "Sign-in is not set up yet", "The GitHub App for this stage is not configured.");

const signInExpired = () =>
  page(400, "Sign-in expired", "That sign-in link is no longer valid.", SIGN_IN_AGAIN);

const signInFailed = () =>
  page(502, "Sign-in failed", "GitHub did not complete the sign-in.", SIGN_IN_AGAIN);

const authorizeUrl = (config: WebConfigShape, clientId: string, state: string) => {
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", `${config.publicUrl}${CALLBACK_PATH}`);
  authorize.searchParams.set("state", state);
  return authorize.toString();
};

export const startLogin = webRoute((request) =>
  Effect.gen(function* () {
    const config = yield* WebConfig;
    if (Option.isNone(config.githubClientId)) return signInUnavailable();
    const nonce = randomToken("", STATE_NONCE_BYTES);
    const next = safeNext(searchParam(request, "next"));
    const state = yield* signState(config.sessionSecret, { nonce, next });
    return redirect(authorizeUrl(config, config.githubClientId.value, state), [
      cookie(STATE_COOKIE, nonce, {
        maxAge: STATE_COOKIE_SECONDS,
        secure: config.secureCookies,
        path: "/auth",
      }),
    ]);
  }),
);

interface Callback {
  readonly request: Request;
  readonly code: string;
  readonly invite: Option.Option<InviteVisit>;
  readonly installedId: string | null;
}

const signInWithGitHub = ({ request, code, invite, installedId }: Callback) =>
  Effect.gen(function* () {
    const config = yield* WebConfig;
    const github = yield* GitHub;
    const store = yield* Store;
    const events = yield* ProductEvents;
    const token = yield* github.exchangeCode(code, `${config.publicUrl}${CALLBACK_PATH}`);
    const user = yield* github.user(token);
    const memberships = yield* membershipsOf(token);
    const signedIn = yield* store.signIn(user, memberships);
    yield* auditAutoApproved(signedIn.tenants);
    yield* events.record({
      name: "sign_in",
      detail: signedIn.newUser ? "new" : "returning",
      country: visitOf(request).country,
    });
    const redeemed = Option.isSome(invite)
      ? yield* attachInvite(user.id, memberships, invite.value, installedId).pipe(
          Effect.orElseSucceed(() => false),
        )
      : false;
    return { user, redeemed };
  });

const signedInRedirect = (next: string, user: GitHubUser, redeemed: boolean) =>
  Effect.gen(function* () {
    const config = yield* WebConfig;
    const secure = config.secureCookies;
    const session = yield* signSession(config.sessionSecret, {
      userId: user.id,
      login: user.login,
      isAdmin: Option.contains(config.adminGithubId, user.id),
    });
    return redirect(next, [
      cookie(SESSION_COOKIE, session, { maxAge: SESSION_DAYS * DAY_SECONDS, secure }),
      cookie(SIGNED_IN_HINT, "1", { maxAge: SESSION_DAYS * DAY_SECONDS, secure, script: true }),
      cookie(STATE_COOKIE, "", { maxAge: 0, secure, path: "/auth" }),
      ...(redeemed ? [cookie(INVITE_COOKIE, "", { maxAge: 0, secure })] : []),
    ]);
  });

// Whatever goes wrong between GitHub and the store, the person gets a page to start over from.
const orSignInFailed = <R>(effect: Effect.Effect<Response, unknown, R>) =>
  effect.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("GitHub sign-in failed", cause).pipe(Effect.as(signInFailed())),
    ),
  );

export const finishLogin = webRoute((request) =>
  Effect.gen(function* () {
    const config = yield* WebConfig;
    const code = searchParam(request, "code");
    const state = yield* verifyState(config.sessionSecret, searchParam(request, "state") ?? "");
    if (!code || Option.isNone(state) || state.value.nonce !== readCookie(request, STATE_COOKIE))
      return signInExpired();
    const next = state.value.next;
    const invite = yield* verifyInvite(config.sessionSecret, readCookie(request, INVITE_COOKIE));
    const installedId = new URL(next, NEXT_BASE).searchParams.get("installed") || null;
    return yield* signInWithGitHub({ request, code, invite, installedId }).pipe(
      Effect.flatMap(({ user, redeemed }) => signedInRedirect(next, user, redeemed)),
      orSignInFailed,
    );
  }),
);

export const logout = webRoute(() =>
  Effect.gen(function* () {
    const { secureCookies: secure } = yield* WebConfig;
    return redirect("/", [
      cookie(SESSION_COOKIE, "", { maxAge: 0, secure }),
      cookie(SIGNED_IN_HINT, "", { maxAge: 0, secure, script: true }),
    ]);
  }),
);

// GitHub sends no user code after an install, and Warmbuild keeps no GitHub tokens, so the user
// signs in again: an installation is linked to a user only when GitHub lists it in that user's
// /user/installations.
export const setup = webRoute((request) => {
  const id = searchParam(request, "installation_id") ?? "";
  const next = `${DASHBOARD}?installed=${encodeURIComponent(id.replace(/[^0-9]/g, ""))}`;
  return Effect.succeed(redirect(`/auth/github/login?next=${encodeURIComponent(next)}`));
});
