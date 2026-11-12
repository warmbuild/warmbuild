import { SESSION_COOKIE } from "@warmbuild/api";
import { hmacKey, randomToken } from "@warmbuild/backend/crypto";
import { Protocol } from "@warmbuild/api";
import { Effect } from "effect";
import type { Env } from "./env.ts";
import { GitHub } from "./GitHub.ts";
import { membershipsOf } from "./Http.ts";
import { cookie, readCookie, SESSION_DAYS, SIGNED_IN_HINT, signSession, signState, verifyState } from "./Sessions.ts";
import { Store } from "./Store.ts";

const STATE_COOKIE = "wb_oauth";
export const DASHBOARD = "/app/";

type Run = <A, E>(effect: Effect.Effect<A, E, GitHub | Store>) => Promise<A>;

const safeNext = (next: string | null) => (next && next.startsWith("/") && !next.startsWith("//") ? next : DASHBOARD);

const redirect = (location: string, cookies: Array<string> = []) => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
};

const page = (status: number, title: string, text: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>` +
      `<body style="font:16px system-ui;max-width:36rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${text}</p><p><a href="/">Warmbuild</a></p>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );

// GET /auth/github: off to GitHub with a signed state that also lives in a cookie.
export const startLogin = async (env: Env, request: Request) => {
  if (!env.GITHUB_CLIENT_ID) return page(503, "Sign-in is not set up yet", "The GitHub App for this stage is not configured.");
  const url = new URL(request.url);
  const nonce = randomToken("", 18);
  const state = await signState(env.SESSION_SECRET, { nonce, next: safeNext(url.searchParams.get("next")) });
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", `${env.PUBLIC_URL}/auth/github/callback`);
  authorize.searchParams.set("state", state);
  return redirect(authorize.toString(), [cookie(STATE_COOKIE, nonce, { maxAge: 600, secure: env.PUBLIC_URL.startsWith("https:"), path: "/auth" })]);
};

// GET /auth/github/callback: the user, their installations and roles, then a session cookie.
export const finishLogin = async (env: Env, request: Request, run: Run) => {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = await verifyState(env.SESSION_SECRET, url.searchParams.get("state") ?? "");
  if (!code || !state || state.nonce !== readCookie(request, STATE_COOKIE)) {
    return page(400, "Sign-in expired", 'That sign-in link is no longer valid. <a href="/auth/github/login">Try again</a>.');
  }
  const secure = env.PUBLIC_URL.startsWith("https:");
  try {
    const user = await run(
      Effect.gen(function* () {
        const github = yield* GitHub;
        const store = yield* Store;
        const token = yield* github.exchangeCode(code, `${env.PUBLIC_URL}/auth/github/callback`);
        const user = yield* github.user(token);
        const memberships = yield* membershipsOf(token);
        yield* store.signIn(user, memberships);
        return user;
      }),
    );
    const session = await signSession(env.SESSION_SECRET, { userId: user.id, login: user.login, isAdmin: user.id === env.ADMIN_GITHUB_ID });
    return redirect(state.next, [
      cookie(SESSION_COOKIE, session, { maxAge: SESSION_DAYS * 86_400, secure }),
      cookie(SIGNED_IN_HINT, "1", { maxAge: SESSION_DAYS * 86_400, secure, script: true }),
      cookie(STATE_COOKIE, "", { maxAge: 0, secure, path: "/auth" }),
    ]);
  } catch {
    return page(502, "Sign-in failed", 'GitHub did not complete the sign-in. <a href="/auth/github/login">Try again</a>.');
  }
};

export const logout = (env: Env) => {
  const secure = env.PUBLIC_URL.startsWith("https:");
  return redirect("/", [cookie(SESSION_COOKIE, "", { maxAge: 0, secure }), cookie(SIGNED_IN_HINT, "", { maxAge: 0, secure, script: true })]);
};

// GET /setup: GitHub sends the user here after installing or changing the app, with
// installation_id and setup_action but no user code. Warmbuild keeps no GitHub tokens, so the user
// signs in again: an installation is linked to a user only when GitHub lists it in that user's
// /user/installations.
export const setup = (request: Request) => {
  const id = new URL(request.url).searchParams.get("installation_id") ?? "";
  const next = `${DASHBOARD}?installed=${encodeURIComponent(id.replace(/[^0-9]/g, ""))}`;
  return redirect(`/auth/github/login?next=${encodeURIComponent(next)}`);
};

const verifySignature = async (secret: string, body: Uint8Array, header: string | null) => {
  if (!header?.startsWith("sha256=")) return false;
  let expected: Uint8Array;
  try {
    expected = Protocol.fromHex(header.slice(7));
  } catch {
    return false;
  }
  return crypto.subtle.verify("HMAC", await hmacKey(secret), expected, body);
};

interface InstallationEvent {
  readonly action: string;
  readonly installation: { readonly id: number; readonly account: { readonly id: number; readonly login: string; readonly type: string } };
}

// POST /github/webhook: installations create pending tenants; an uninstall drops the installation
// (the tenant's status is the admin's call).
export const webhook = async (env: Env, request: Request, run: Run) => {
  if (!env.GITHUB_WEBHOOK_SECRET) return new Response("webhook secret not configured", { status: 503 });
  const body = new Uint8Array(await request.arrayBuffer());
  if (!(await verifySignature(env.GITHUB_WEBHOOK_SECRET, body, request.headers.get("x-hub-signature-256")))) {
    return new Response("bad signature", { status: 401 });
  }
  const event = request.headers.get("x-github-event");
  if (event !== "installation") return new Response(null, { status: 204 });
  let payload: InstallationEvent;
  try {
    payload = JSON.parse(new TextDecoder().decode(body)) as InstallationEvent;
  } catch {
    return new Response("bad payload", { status: 400 });
  }
  const i = payload.installation;
  const installation = {
    id: String(i.id),
    account: { id: String(i.account.id), login: i.account.login, type: i.account.type === "Organization" ? ("Organization" as const) : ("User" as const) },
  };
  await run(
    Effect.gen(function* () {
      const store = yield* Store;
      if (payload.action === "created" || payload.action === "unsuspend" || payload.action === "new_permissions_accepted") {
        yield* store.installed(installation);
        yield* store.audit({ adminId: "github", action: `installation:${payload.action}`, tenantId: installation.account.id, detail: { login: installation.account.login } });
      } else if (payload.action === "deleted" || payload.action === "suspend") {
        const tenant = yield* store.uninstalled(installation.id);
        yield* store.audit({ adminId: "github", action: `installation:${payload.action}`, tenantId: tenant._tag === "Some" ? tenant.value : installation.account.id, detail: { login: installation.account.login } });
      }
    }),
  );
  return new Response(null, { status: 204 });
};
