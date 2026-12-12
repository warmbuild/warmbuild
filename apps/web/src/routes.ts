import { SESSION_COOKIE } from "@warmbuild/api";
import { hmacKey, randomToken } from "@warmbuild/backend/crypto";
import { Protocol } from "@warmbuild/api";
import { Effect } from "effect";
import { markMilestone, recordEvent, visitOf } from "@warmbuild/backend/events";
import type { Env, WebEnv } from "./env.ts";
import { GitHub } from "./github.ts";
import { membershipsOf } from "./http.ts";
import {
  AUTO_REDEEM_SLACK_MS,
  CODE,
  InviteLinks,
  linkStatus,
  normalizeCode,
  redeemInviteLink,
} from "./invite-links.ts";
import {
  cookie,
  INVITE_COOKIE,
  INVITE_DAYS,
  readCookie,
  SESSION_DAYS,
  SIGNED_IN_HINT,
  signInvite,
  signSession,
  signState,
  verifyInvite,
  verifyState,
} from "./sessions.ts";
import { type NewTenant, Store } from "./store.ts";

const STATE_COOKIE = "wb_oauth";
export const DASHBOARD = "/app/";

type Run = <A, E>(effect: Effect.Effect<A, E, GitHub | Store | InviteLinks | WebEnv>) => Promise<A>;

// A path on this site only. Browsers read `/\host` and `/<tab>/host` as `//host`, so the value is
// parsed the way they parse it and must stay on the origin it was resolved against.
const NEXT_BASE = "https://next.invalid";
export const safeNext = (next: string | null) => {
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (!next || !next.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(next)) return DASHBOARD;
  try {
    const url = new URL(next, NEXT_BASE);
    return url.origin === NEXT_BASE ? url.pathname + url.search + url.hash : DASHBOARD;
  } catch {
    return DASHBOARD;
  }
};

const redirect = (location: string, cookies: Array<string> = []) => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
};

// The server's own pages (sign-in and invite-link failures) in the dashboard's colours: warm paper
// in light, soot in dark, one near-black button. Inline, because the page's CSP allows no files.
const PAGE_STYLE = [
  ":root{color-scheme:light dark;--bg:#faf7f3;--surface:#fffdfa;--border:#e0d7cc;--text:#1c1714;",
  "--muted:#5a4e44;--button:#1c1714;--on-button:#fff}",
  "@media (prefers-color-scheme:dark){:root{--bg:#0b0908;--surface:#12100e;--border:#2f2924;",
  "--text:#f5f1ec;--muted:#b3a99f;--button:#f5f1ec;--on-button:#0b0908}}",
  "body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}",
  "main{max-width:32rem;margin:12vh auto;padding:0 1rem}",
  ".brand{color:var(--text);font-weight:600;text-decoration:none}",
  ".card{margin-top:1.5rem;padding:1.5rem;background:var(--surface);border:1px solid var(--border);",
  "border-radius:8px}",
  "h1{margin:0 0 .5rem;font-size:1.25rem}p{margin:0;color:var(--muted)}",
  ".button{display:inline-block;margin-top:1.25rem;padding:.5rem .875rem;border-radius:6px;",
  "background:var(--button);color:var(--on-button);font-weight:500;text-decoration:none}",
].join("");

interface PageAction {
  readonly href: string;
  readonly label: string;
}

const SIGN_IN_AGAIN: PageAction = { href: "/auth/github/login", label: "Sign in again" };

const page = (
  status: number,
  title: string,
  text: string,
  action?: PageAction,
  headers: Record<string, string> = {},
) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      `<title>${title}</title><style>${PAGE_STYLE}</style>` +
      `<main><a class="brand" href="/">Warmbuild</a><div class="card"><h1>${title}</h1><p>${text}</p>` +
      (action ? `<a class="button" href="${action.href}">${action.label}</a>` : "") +
      `</div></main>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        ...headers,
      },
    },
  );

const auditNew = (env: Env, created: ReadonlyArray<NewTenant>) =>
  Effect.gen(function* () {
    const store = yield* Store;
    for (const t of created) {
      if (!t.approved) continue;
      yield* store.audit({
        adminId: "auto",
        action: "status:approved",
        tenantId: t.id,
        detail: { login: t.login, auto: true },
      });
      yield* Effect.promise(() =>
        markMilestone(env.DB, env.EVENTS, t.id, "approved", "auto").catch(() => false),
      );
    }
  });

// GET /r/<code>: an invite link. A good one sets a signed cookie that survives the GitHub sign-in
// and the App install, then sends the visitor on: to the dashboard when signed in, else to the
// landing page. A bad one says so; signing up still works, without the invite.
export const inviteVisit = async (env: Env, request: Request, run: Run) => {
  let raw = "";
  try {
    raw = decodeURIComponent(new URL(request.url).pathname.slice("/r/".length)).replace(/\/+$/, "");
  } catch {
    raw = "";
  }
  const code = normalizeCode(raw);
  const found = CODE.test(code) ? await run(InviteLinks.use((l) => l.byCode(code))) : undefined;
  const link = found && found._tag === "Some" ? found.value : undefined;
  const status = link ? linkStatus(link) : "unknown";
  recordEvent(env.EVENTS, {
    ...visitOf(request),
    path: "/r/",
    name: "invite_visit",
    invite: link?.code ?? (CODE.test(code) ? code : "invalid"),
    detail: status,
  });
  if (!link || status !== "active") {
    const why =
      status === "expired"
        ? "has expired"
        : status === "exhausted"
          ? "has been used by as many accounts as it allows"
          : status === "disabled"
            ? "is no longer active"
            : "is not one we know";
    return page(
      status === "unknown" ? 404 : 410,
      "This invite link can’t be used",
      `The link ${why}. You can still sign up: install the GitHub App and your account is set up as usual.`,
      {
        href: `/auth/github/login?next=${encodeURIComponent(DASHBOARD)}`,
        label: "Sign up with GitHub",
      },
      { "cache-control": "no-store" },
    );
  }
  const secure = env.PUBLIC_URL.startsWith("https:");
  const value = await signInvite(env.SESSION_SECRET, { code: link.code, visitedAt: Date.now() });
  const signedIn = readCookie(request, SIGNED_IN_HINT) === "1";
  return redirect(signedIn ? DASHBOARD : `/?invite=${encodeURIComponent(link.code)}`, [
    cookie(INVITE_COOKIE, value, { maxAge: INVITE_DAYS * 86_400, secure }),
  ]);
};

// At sign-in with an invite cookie: remember the claim for the installation webhook, and redeem
// it right away for the account just installed (the installation id /setup passed on), or else for
// the one account the user administers that was installed since the visit.
const attachInvite = (
  userId: string,
  memberships: ReadonlyArray<{
    readonly installation: { readonly id: string; readonly account: { readonly id: string } };
    readonly role: "admin" | "member";
  }>,
  invite: { readonly code: string; readonly visitedAt: number },
  installedId: string | null,
) =>
  Effect.gen(function* () {
    const links = yield* InviteLinks;
    const store = yield* Store;
    const link = yield* links.byCode(invite.code);
    if (link._tag === "None" || linkStatus(link.value) !== "active") return false;
    yield* links.claim(userId, link.value.id, invite.visitedAt);
    let eligible: Array<string> = [];
    for (const m of memberships) {
      if (m.role !== "admin") continue;
      const tenant = yield* store.tenant(m.installation.account.id);
      if (tenant._tag === "None" || tenant.value.status === "revoked") continue;
      if ((yield* links.redemptionOf(tenant.value.id))._tag === "Some") continue;
      if (installedId && m.installation.id === installedId) {
        eligible = [tenant.value.id];
        break;
      }
      if (tenant.value.created_at >= invite.visitedAt - AUTO_REDEEM_SLACK_MS)
        eligible.push(tenant.value.id);
    }
    if (eligible.length !== 1) return false;
    const result = yield* redeemInviteLink(eligible[0]!, link.value.id, userId);
    return result._tag === "Redeemed";
  });

// The installer's invite claim, redeemed for an account installed since their visit.
const redeemClaim = (userId: string, tenantId: string) =>
  Effect.gen(function* () {
    const links = yield* InviteLinks;
    const store = yield* Store;
    const claim = yield* links.claimOf(userId);
    if (claim._tag === "None") return;
    const tenant = yield* store.tenant(tenantId);
    if (
      tenant._tag === "None" ||
      tenant.value.created_at < claim.value.visitedAt - AUTO_REDEEM_SLACK_MS
    )
      return;
    yield* redeemInviteLink(tenantId, claim.value.linkId, userId);
  });

// GET /auth/github: off to GitHub with a signed state that also lives in a cookie.
export const startLogin = async (env: Env, request: Request) => {
  if (!env.GITHUB_CLIENT_ID)
    return page(
      503,
      "Sign-in is not set up yet",
      "The GitHub App for this stage is not configured.",
    );
  const url = new URL(request.url);
  const nonce = randomToken("", 18);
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
      maxAge: 600,
      secure: env.PUBLIC_URL.startsWith("https:"),
      path: "/auth",
    }),
  ]);
};

// GET /auth/github/callback: the user, their installations and roles, then a session cookie.
export const finishLogin = async (env: Env, request: Request, run: Run) => {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = await verifyState(env.SESSION_SECRET, url.searchParams.get("state") ?? "");
  if (!code || !state || state.nonce !== readCookie(request, STATE_COOKIE)) {
    return page(400, "Sign-in expired", "That sign-in link is no longer valid.", SIGN_IN_AGAIN);
  }
  const secure = env.PUBLIC_URL.startsWith("https:");
  const invite = await verifyInvite(env.SESSION_SECRET, readCookie(request, INVITE_COOKIE));
  const installedId =
    new URL(state.next, "https://next.invalid").searchParams.get("installed") || null;
  try {
    const { user, redeemed } = await run(
      Effect.gen(function* () {
        const github = yield* GitHub;
        const store = yield* Store;
        const token = yield* github.exchangeCode(code, `${env.PUBLIC_URL}/auth/github/callback`);
        const user = yield* github.user(token);
        const memberships = yield* membershipsOf(token);
        const signedIn = yield* store.signIn(user, memberships);
        yield* auditNew(env, signedIn.tenants);
        recordEvent(env.EVENTS, {
          name: "sign_in",
          detail: signedIn.newUser ? "new" : "returning",
          country: visitOf(request).country,
        });
        // The sign-in stands even if the invite cannot be attached.
        const redeemed = invite
          ? yield* attachInvite(user.id, memberships, invite, installedId).pipe(
              Effect.orElseSucceed(() => false),
            )
          : false;
        return { user, redeemed };
      }),
    );
    const session = await signSession(env.SESSION_SECRET, {
      userId: user.id,
      login: user.login,
      isAdmin: user.id === env.ADMIN_GITHUB_ID,
    });
    return redirect(state.next, [
      cookie(SESSION_COOKIE, session, { maxAge: SESSION_DAYS * 86_400, secure }),
      cookie(SIGNED_IN_HINT, "1", { maxAge: SESSION_DAYS * 86_400, secure, script: true }),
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
  readonly installation: {
    readonly id: number;
    readonly account: { readonly id: number; readonly login: string; readonly type: string };
  };
  // The GitHub user who installed or uninstalled.
  readonly sender?: { readonly id: number; readonly login: string };
}

// POST /github/webhook: installations create tenants (approved or pending, per the auto_approve
// setting) and redeem the installer's invite claim; an uninstall drops the installation (the
// tenant's status is the admin's call).
export const webhook = async (env: Env, request: Request, run: Run) => {
  if (!env.GITHUB_WEBHOOK_SECRET)
    return new Response("webhook secret not configured", { status: 503 });
  const body = new Uint8Array(await request.arrayBuffer());
  if (
    !(await verifySignature(
      env.GITHUB_WEBHOOK_SECRET,
      body,
      request.headers.get("x-hub-signature-256"),
    ))
  ) {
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
    account: {
      id: String(i.account.id),
      login: i.account.login,
      type: i.account.type === "Organization" ? ("Organization" as const) : ("User" as const),
    },
  };
  await run(
    Effect.gen(function* () {
      const store = yield* Store;
      if (
        payload.action === "created" ||
        payload.action === "unsuspend" ||
        payload.action === "new_permissions_accepted"
      ) {
        const created = yield* store.installed(installation);
        yield* store.audit({
          adminId: "github",
          action: `installation:${payload.action}`,
          tenantId: installation.account.id,
          detail: { login: installation.account.login },
        });
        yield* auditNew(env, created._tag === "Some" ? [created.value] : []);
        if (payload.action === "created")
          recordEvent(env.EVENTS, {
            name: "app_install",
            tenantId: installation.account.id,
            detail: installation.account.type,
          });
        if (payload.action === "created" && payload.sender)
          yield* redeemClaim(String(payload.sender.id), installation.account.id).pipe(
            Effect.ignore,
          );
      } else if (payload.action === "deleted" || payload.action === "suspend") {
        const tenant = yield* store.uninstalled(installation.id);
        if (payload.action === "deleted")
          recordEvent(env.EVENTS, { name: "app_uninstall", tenantId: installation.account.id });
        yield* store.audit({
          adminId: "github",
          action: `installation:${payload.action}`,
          tenantId: tenant._tag === "Some" ? tenant.value : installation.account.id,
          detail: { login: installation.account.login },
        });
      }
    }),
  );
  return new Response(null, { status: 204 });
};
