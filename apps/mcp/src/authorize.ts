import type {
  AuthRequest,
  ConsentDescription,
  OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { verifyMcpGrant } from "@warmbuild/backend/mcp-grant";
import type { Env, McpUser } from "./env.ts";
import { MCP_PATH } from "./server.ts";

// The OAuth pages MCP clients send people to. Warmbuild's users sign in with GitHub on the
// dashboard, so after consent this Worker hands the browser to the dashboard's /auth/mcp, which
// signs the user in if needed and comes back with a short-lived grant signed with the shared secret
// (apps/web/src/mcp-sign-in.ts, packages/backend/src/mcp-grant.ts). The OAuth provider binds the consent and the state to this browser,
// so a grant is no use in any other.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (status: number, title: string, body: string, headers = new Headers()) => {
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  // The consent page gets these from the OAuth provider; the other pages get them here.
  if (!headers.has("content-security-policy"))
    headers.set(
      "content-security-policy",
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
  headers.set("x-frame-options", "DENY");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>` +
      `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;color:#1a1a1a;background:#fff}` +
      `@media (prefers-color-scheme:dark){body{color:#eee;background:#141414}a{color:#8ab4ff}}` +
      `button{font:inherit;padding:.5rem 1.1rem;margin-right:.5rem;border-radius:.4rem;border:1px solid #888;background:transparent;color:inherit;cursor:pointer}` +
      `button[value=approve]{background:#d9480f;border-color:#d9480f;color:#fff}.warn{padding:.6rem .8rem;border-left:3px solid #d9480f}</style>` +
      `<h1>${esc(title)}</h1>${body}`,
    { status, headers },
  );
};

const consentPage = (d: ConsentDescription, handle: string, headers: Headers) =>
  page(
    200,
    `Allow ${d.clientName} to read Warmbuild?`,
    `<p><strong>${esc(d.clientName)}</strong> asks to read your Warmbuild CI reports: repositories, job reports, cache hits and misses, findings and tests. It cannot change anything.</p>` +
      `<p>${d.clientDomain ? `Published by <strong>${esc(d.clientDomain)}</strong>.` : "This app registered itself; its name is not verified."} Access goes to <strong>${esc(d.redirectHost)}</strong>.</p>` +
      (d.redirectIsLoopback
        ? `<p class="warn">This sends access to an app on your computer. Continue only if you just started connecting from it.</p>`
        : "") +
      `<p>Next you sign in with GitHub on the Warmbuild dashboard, if you are not signed in already.</p>` +
      `<form method="post"><input type="hidden" name="handle" value="${esc(handle)}">` +
      `<button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></form>`,
    headers,
  );

const failed = (error: unknown) =>
  page(
    400,
    "This sign-in link does not work",
    `<p>${esc(error instanceof Error ? error.message : String(error))}</p><p>Start again from your MCP client.</p>`,
  );

const redirect = (location: string, headers = new Headers()) => {
  headers.set("location", location);
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers });
};

export const authorize = async (request: Request, env: Env): Promise<Response> => {
  const oauth = env.OAUTH_PROVIDER as OAuthHelpers;
  const url = new URL(request.url);

  if (url.pathname === "/authorize" && request.method === "GET") {
    try {
      const auth = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(auth);
      const consent = await oauth.beginConsent(auth);
      return consentPage(details, consent.handle, consent.headers);
    } catch (e) {
      return failed(e);
    }
  }

  if (url.pathname === "/authorize" && request.method === "POST") {
    try {
      const form = await request.formData();
      const handleField = form.get("handle");
      const handle = typeof handleField === "string" ? handleField : "";
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(request, handle, { scope: ["read"] });
      const { state, headers } = await oauth.beginUpstream(approved.request, {
        headers: approved.headers,
      });
      return redirect(`${env.WEB_URL}/auth/mcp?state=${encodeURIComponent(state)}`, headers);
    } catch (e) {
      return failed(e);
    }
  }

  if (url.pathname === "/callback" && request.method === "GET") {
    let resumed: { request: AuthRequest; headers: Headers };
    try {
      resumed = await oauth.finishUpstream(request);
    } catch (e) {
      return failed(e);
    }
    const grant = await verifyMcpGrant(
      env.SESSION_SECRET,
      url.searchParams.get("grant") ?? "",
      url.searchParams.get("state") ?? "",
    );
    if (!grant) {
      return page(
        400,
        "Sign-in expired",
        "<p>The GitHub sign-in did not come back in time. Start again from your MCP client.</p>",
        resumed.headers,
      );
    }
    const user: McpUser = { userId: grant.userId, login: grant.login, isAdmin: grant.isAdmin };
    const { redirectTo } = await oauth.completeAuthorization({
      request: resumed.request,
      userId: user.userId,
      metadata: { login: user.login },
      scope: ["read"],
      props: user,
    });
    return redirect(redirectTo, resumed.headers);
  }

  if (url.pathname === "/" && request.method === "GET") {
    return page(
      200,
      "Warmbuild MCP server",
      `<p>Add <code>${esc(env.PUBLIC_URL + MCP_PATH)}</code> to your MCP client as a remote (Streamable HTTP) server; it signs you in with GitHub.</p>` +
        `<p><a href="${esc(env.WEB_URL)}/docs/agents/#mcp">How to add it to Claude, Cursor and Codex</a></p>`,
    );
  }
  return new Response("not found", { status: 404 });
};
