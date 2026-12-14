import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";

// Pages are Web Responses: the provider's headers carry several Set-Cookie values, which
// Effect's Headers would join into one.

const CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'";

const STYLE =
  "<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;" +
  "padding:0 1rem;color:#1a1a1a;background:#fff}" +
  "@media (prefers-color-scheme:dark){body{color:#eee;background:#141414}a{color:#8ab4ff}}" +
  "button{font:inherit;padding:.5rem 1.1rem;margin-right:.5rem;border-radius:.4rem;" +
  "border:1px solid #888;background:transparent;color:inherit;cursor:pointer}" +
  "button[value=approve]{background:#d9480f;border-color:#d9480f;color:#fff}" +
  ".warn{padding:.6rem .8rem;border-left:3px solid #d9480f}</style>";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const page = (status: number, title: string, body: string, headers = new Headers()) => {
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  if (!headers.has("content-security-policy")) {
    headers.set("content-security-policy", CONTENT_SECURITY_POLICY);
  }
  headers.set("x-frame-options", "DENY");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width">' +
      `<title>${escapeHtml(title)}</title>` +
      STYLE +
      `<h1>${escapeHtml(title)}</h1>${body}`,
    { status, headers },
  );
};

const publisher = (description: ConsentDescription) =>
  description.clientDomain
    ? `Published by <strong>${escapeHtml(description.clientDomain)}</strong>.`
    : "This app registered itself; its name is not verified.";

const loopbackWarning = (description: ConsentDescription) =>
  description.redirectIsLoopback
    ? '<p class="warn">This sends access to an app on your computer. ' +
      "Continue only if you just started connecting from it.</p>"
    : "";

export const consentPage = (description: ConsentDescription, handle: string, headers: Headers) =>
  page(
    200,
    `Allow ${description.clientName} to read Warmbuild?`,
    `<p><strong>${escapeHtml(description.clientName)}</strong> asks to read your Warmbuild ` +
      "CI reports: repositories, job reports, cache hits and misses, findings and tests. " +
      "It cannot change anything.</p>" +
      `<p>${publisher(description)} Access goes to ` +
      `<strong>${escapeHtml(description.redirectHost)}</strong>.</p>` +
      loopbackWarning(description) +
      "<p>Next you sign in with GitHub on the Warmbuild dashboard, " +
      "if you are not signed in already.</p>" +
      `<form method="post"><input type="hidden" name="handle" value="${escapeHtml(handle)}">` +
      '<button name="decision" value="approve">Allow</button>' +
      '<button name="decision" value="deny">Deny</button></form>',
    headers,
  );

export const failedPage = (message: string) =>
  page(
    400,
    "This sign-in link does not work",
    `<p>${escapeHtml(message)}</p><p>Start again from your MCP client.</p>`,
  );

export const expiredPage = (headers: Headers) =>
  page(
    400,
    "Sign-in expired",
    "<p>The GitHub sign-in did not come back in time. Start again from your MCP client.</p>",
    headers,
  );

export const homePage = (mcpUrl: string, webUrl: string) =>
  page(
    200,
    "Warmbuild MCP server",
    `<p>Add <code>${escapeHtml(mcpUrl)}</code> to your MCP client as a remote ` +
      "(Streamable HTTP) server; it signs you in with GitHub.</p>" +
      `<p><a href="${escapeHtml(webUrl)}/docs/agents/#mcp">` +
      "How to add it to Claude, Cursor and Codex</a></p>",
  );

export const redirect = (location: string, headers = new Headers()) => {
  headers.set("location", location);
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers });
};

export const notFound = () => new Response("not found", { status: 404 });
