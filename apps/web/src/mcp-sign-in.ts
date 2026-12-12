import { SESSION_COOKIE } from "@warmbuild/api";
import { recordEvent } from "@warmbuild/backend/events";
import { signMcpGrant } from "@warmbuild/backend/mcp-grant";
import type { Env } from "./env.ts";
import { readCookie, verifySession } from "./sessions.ts";

// GET /auth/mcp?state=…: the MCP Worker's sign-in. After the user allowed an MCP client there, the
// browser comes here; a signed-in user goes straight back with a two-minute grant for that `state`,
// anyone else signs in with GitHub first. The way back is the configured MCP_URL only, and the
// state works only in the browser that gave consent (the MCP Worker checks both), so this page
// cannot hand a sign-in to anyone else.
export const mcpSignIn = async (env: Env, request: Request) => {
  if (!env.MCP_URL)
    return new Response("the MCP server is not set up on this stage", { status: 404 });
  const state = new URL(request.url).searchParams.get("state") ?? "";
  if (!/^[\w.~-]{16,512}$/.test(state)) return new Response("bad state", { status: 400 });
  const session = await verifySession(
    env.SESSION_SECRET,
    readCookie(request, SESSION_COOKIE) ?? "",
  );
  const headers = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer" });
  if (!session) {
    headers.set(
      "location",
      `/auth/github/login?next=${encodeURIComponent(`/auth/mcp?state=${state}`)}`,
    );
    return new Response(null, { status: 302, headers });
  }
  const grant = await signMcpGrant(env.SESSION_SECRET, {
    state,
    userId: session.userId,
    login: session.login,
    isAdmin: session.isAdmin,
  });
  recordEvent(env.EVENTS, { name: "mcp_sign_in" });
  headers.set(
    "location",
    `${env.MCP_URL}/callback?state=${encodeURIComponent(state)}&grant=${encodeURIComponent(grant)}`,
  );
  return new Response(null, { status: 302, headers });
};
