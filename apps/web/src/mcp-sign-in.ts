import { SESSION_COOKIE } from "@warmbuild/api";
import { signMcpGrant } from "@warmbuild/backend/mcp-grant";
import { Effect, Option, Redacted } from "effect";
import { WebConfig } from "./config.ts";
import { ProductEvents } from "./product-events.ts";
import { searchParam, webRoute } from "./routes.ts";
import { readCookie, verifySession } from "./sessions.ts";

const STATE = /^[\w.~-]{16,512}$/;

const noStore = () =>
  new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer" });

const found = (location: string) => {
  const headers = noStore();
  headers.set("location", location);
  return new Response(null, { status: 302, headers });
};

const signInFirst = (state: string) =>
  found(`/auth/github/login?next=${encodeURIComponent(`/auth/mcp?state=${state}`)}`);

// The way back is the configured MCP_URL only, and the state works only in the browser that gave
// consent (the MCP Worker checks both), so this page cannot hand a sign-in to anyone else.
export const mcpSignIn = webRoute((request) =>
  Effect.gen(function* () {
    const config = yield* WebConfig;
    const events = yield* ProductEvents;
    if (Option.isNone(config.mcpUrl))
      return new Response("the MCP server is not set up on this stage", { status: 404 });
    const state = searchParam(request, "state") ?? "";
    if (!STATE.test(state)) return new Response("bad state", { status: 400 });
    const token = readCookie(request, SESSION_COOKIE) ?? "";
    const session = yield* verifySession(config.sessionSecret, token);
    if (Option.isNone(session)) return signInFirst(state);
    const { userId, login, isAdmin } = session.value;
    const grant = yield* Effect.promise(() =>
      signMcpGrant(Redacted.value(config.sessionSecret), { state, userId, login, isAdmin }),
    );
    yield* events.record({ name: "mcp_sign_in" });
    const query = `state=${encodeURIComponent(state)}&grant=${encodeURIComponent(grant)}`;
    return found(`${config.mcpUrl.value}/callback?${query}`);
  }),
);
