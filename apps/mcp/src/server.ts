import { D1Client } from "@effect/sql-d1";
import { signJson, verifyJson } from "@warmbuild/backend/crypto";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { Context, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";
import { Access, CurrentUser } from "./access.ts";
import type { Env, McpUser } from "./env.ts";
import { ToolsLive, WarmbuildTools } from "./tools.ts";

export const VERSION = "1.0.0";
export const MCP_PATH = "/mcp";

// The signed-in user, as the OAuth provider hands it over. Set here only: an incoming copy is dropped.
const USER_HEADER = "x-warmbuild-mcp-user";
const SESSION_HEADER = "mcp-session-id";

const INSTRUCTIONS =
  "Warmbuild reads the CI reports its GitHub Action uploads for Xcode builds: where each job's minutes went, compilation cache hits and misses, slow, flaky and failing tests, and test selection on pull requests. Start with list_repositories; every other tool takes owner/name. ci_checkup works on any public repository, with or without Warmbuild: where its macOS minutes on GitHub Actions go. Results are names, durations and counts, never source or logs. All tools read; none changes anything.";

class Unauthorized extends Schema.Error<Unauthorized>("warmbuild/mcp/Unauthorized")({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("Unauthorized"),
  code: Schema.tag(-32001),
}) {}

const Auth = McpServer.middleware<{ provides: CurrentUser }>()((effect, { headers }) => {
  const raw = headers[USER_HEADER];
  if (raw === undefined) return Effect.fail(new Unauthorized({ message: "sign in to Warmbuild" }));
  return Effect.provideService(effect, CurrentUser, JSON.parse(raw) as McpUser);
});

// 2026-07-28 is sessionless. The 2025 revisions keep a session, which lives in one server's memory;
// see `handle` for how it survives Workers' many isolates.
const protocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
] as const;

const appLayer = (env: Env) => {
  const sql = D1Client.layer({ db: env.DB }).pipe(Layer.orDie);
  const services = Layer.mergeAll(Access.layer, CiReports.layer).pipe(Layer.provide(sql));
  const registrations = McpServer.toolkit(WarmbuildTools).pipe(
    Layer.provide(Auth.layer),
    Layer.provide(ToolsLive),
    Layer.provide(services),
  );
  return McpServer.layerHttp({
    name: "warmbuild",
    version: VERSION,
    instructions: INSTRUCTIONS,
    websiteUrl: env.WEB_URL || undefined,
    path: MCP_PATH,
    protocols,
    allowSubscriptions: false,
    registrations,
  }).pipe(Layer.provide(HttpServer.layerServices));
};

// The session a 2025 client holds, signed: the initialize parameters it negotiated, bound to the user.
interface SessionToken {
  readonly u: string;
  readonly v: string;
  readonly c: unknown;
  readonly i: unknown;
  readonly n: string;
}
const sessionKey = (secret: string) => `mcp-session:${secret}`;

const jsonRpc = (method: string, params?: unknown, id?: number | string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    ...(id === undefined ? {} : { id }),
    method,
    ...(params === undefined ? {} : { params }),
  });

export const makeMcp = (env: Env) => {
  const layer = appLayer(env);

  // One MCP server per request: nothing outlives the request, so no fiber or I/O crosses between
  // requests, which Workers forbid. A 2025 session id is a signed copy of its initialize request;
  // a request carrying one first replays initialize on this request's server, then runs.
  const handle = async (request: Request, user: McpUser): Promise<Response> => {
    const app = HttpRouter.toWebHandler(layer, { disableLogger: true });
    try {
      const headers = new Headers(request.headers);
      headers.set(
        USER_HEADER,
        JSON.stringify({ userId: user.userId, login: user.login, isAdmin: user.isAdmin }),
      );
      const outer = headers.get(SESSION_HEADER);
      headers.delete(SESSION_HEADER);
      const body = request.method === "POST" ? await request.text() : undefined;
      const send = async (h: Headers, text: string | undefined) => {
        const response = await app.handler(
          new Request(request.url, {
            method: request.method === "POST" || text !== undefined ? "POST" : request.method,
            headers: h,
            ...(text === undefined ? {} : { body: text }),
          }),
          Context.empty(),
        );
        // Read the whole body before the server goes away.
        return new Response(response.body ? await response.arrayBuffer() : null, response);
      };

      if (outer !== null) {
        const token = (await verifyJson(sessionKey(env.SESSION_SECRET), outer)) as
          | SessionToken
          | undefined;
        // Unknown or someone else's: 404 tells the client to start a new session.
        if (!token || token.u !== user.userId) return new Response(null, { status: 404 });
        if (request.method === "DELETE") return new Response(null, { status: 204 });
        const init = new Headers({
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          [USER_HEADER]: headers.get(USER_HEADER)!,
        });
        const initialized = await send(
          init,
          jsonRpc(
            "initialize",
            { protocolVersion: token.v, capabilities: token.c, clientInfo: token.i },
            "warmbuild-replay",
          ),
        );
        const inner = initialized.headers.get(SESSION_HEADER);
        if (!inner) return new Response(null, { status: 404 });
        init.set(SESSION_HEADER, inner);
        init.set("mcp-protocol-version", token.v);
        await send(init, jsonRpc("notifications/initialized"));
        headers.set(SESSION_HEADER, inner);
        const response = await send(headers, body);
        const out = new Response(response.body, response);
        if (out.headers.has(SESSION_HEADER)) out.headers.set(SESSION_HEADER, outer);
        return out;
      }

      const response = await send(headers, body);
      const inner = response.headers.get(SESSION_HEADER);
      if (!inner || body === undefined) return response;
      // A 2025 initialize: hand out the signed session instead of this server's id.
      const params =
        (JSON.parse(body) as { params?: { capabilities?: unknown; clientInfo?: unknown } })
          .params ?? {};
      const token: SessionToken = {
        u: user.userId,
        v: response.headers.get("mcp-protocol-version") ?? "2025-11-25",
        c: params.capabilities ?? {},
        i: params.clientInfo ?? { name: "unknown", version: "0" },
        n: crypto.randomUUID(),
      };
      const out = new Response(response.body, response);
      out.headers.set(SESSION_HEADER, await signJson(sessionKey(env.SESSION_SECRET), token));
      return out;
    } finally {
      await app.dispose();
    }
  };

  return { handle };
};
