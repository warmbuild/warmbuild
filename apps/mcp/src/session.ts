import { signJson, verifyJson } from "@warmbuild/backend/crypto";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { Access } from "./access.ts";
import { McpConfig } from "./config.ts";
import { mcpServerLayer } from "./server.ts";
import type { McpUser } from "./user.ts";

// One MCP server per request: nothing outlives the request, so no fiber or I/O crosses between
// requests, which Workers forbid. A 2025 session id is a signed copy of its initialize request;
// a request carrying one first replays initialize on this request's server, then runs.

const SESSION_HEADER = "mcp-session-id";
const PROTOCOL_HEADER = "mcp-protocol-version";
const DEFAULT_PROTOCOL = "2025-11-25";
const REPLAY_ID = "warmbuild-replay";

const SessionToken = Schema.Struct({
  u: Schema.String,
  v: Schema.String,
  c: Schema.Unknown,
  i: Schema.Unknown,
  n: Schema.String,
});
type SessionToken = typeof SessionToken.Type;

const InitializeParams = Schema.Struct({
  capabilities: Schema.optional(Schema.Unknown),
  clientInfo: Schema.optional(Schema.Unknown),
});
const InitializeBody = Schema.fromJsonString(
  Schema.Struct({ params: Schema.optional(InitializeParams) }),
);

type Send = (headers: Headers, body: string | undefined) => Effect.Effect<Response>;

const sessionKey = (secret: Redacted.Redacted) => `mcp-session:${Redacted.value(secret)}`;

const jsonRpc = (method: string, params?: unknown, id?: number | string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    ...(id === undefined ? {} : { id }),
    method,
    ...(params === undefined ? {} : { params }),
  });

const rpcHeaders = (extra: Record<string, string> = {}) =>
  new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...extra,
  });

// The inner server's session id; missing or empty when it started none.
const innerSessionId = (response: Response) => {
  const sessionId = response.headers.get(SESSION_HEADER);
  if (sessionId === null || sessionId === "") return undefined;
  return sessionId;
};

// The server goes away with the request's scope, so its response is read in full first.
const readWhole = (response: Response) =>
  response.body === null
    ? Effect.succeed(new Response(null, response))
    : Effect.promise(() => response.arrayBuffer()).pipe(
        Effect.map((body) => new Response(body, response)),
      );

const innerRequest = (request: Request, headers: Headers, body: string | undefined) =>
  new Request(request.url, {
    method: request.method === "POST" || body !== undefined ? "POST" : request.method,
    headers,
    ...(body === undefined ? {} : { body }),
  });

const openServer = (request: Request, user: McpUser) =>
  Effect.gen(function* () {
    const config = yield* McpConfig;
    // Only these: the whole context would hand the server this Worker's router to register on.
    const context = yield* Effect.context<Access | CiReports>();
    const services = Context.pick(Access, CiReports)(context);
    const layer = mcpServerLayer({
      user,
      websiteUrl: config.webUrl === "" ? undefined : config.webUrl,
    }).pipe(Layer.provide(Layer.succeedContext(services)));
    const app = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layer, { disableLogger: true })),
      (server) => Effect.promise(() => server.dispose()),
    );
    const send: Send = (headers, body) =>
      Effect.gen(function* () {
        const inner = innerRequest(request, headers, body);
        const response = yield* Effect.promise(() => app.handler(inner));
        return yield* readWhole(response);
      });
    return send;
  });

const readBody = (request: Request) =>
  request.method === "POST"
    ? Effect.promise(() => request.text())
    : Effect.succeed<string | undefined>(undefined);

const withSessionId = (response: Response, sessionId: string) => {
  const out = new Response(response.body, response);
  out.headers.set(SESSION_HEADER, sessionId);
  return out;
};

const readToken = (outer: string) =>
  Effect.gen(function* () {
    const config = yield* McpConfig;
    const value = yield* Effect.promise(() => verifyJson(sessionKey(config.sessionSecret), outer));
    return Schema.decodeUnknownOption(SessionToken)(value);
  });

const replayInitialize = (send: Send, token: SessionToken) =>
  Effect.gen(function* () {
    const params = { protocolVersion: token.v, capabilities: token.c, clientInfo: token.i };
    const initialized = yield* send(rpcHeaders(), jsonRpc("initialize", params, REPLAY_ID));
    const inner = innerSessionId(initialized);
    if (inner === undefined) return Option.none<string>();
    const headers = rpcHeaders({ [SESSION_HEADER]: inner, [PROTOCOL_HEADER]: token.v });
    yield* send(headers, jsonRpc("notifications/initialized"));
    return Option.some(inner);
  });

interface Incoming {
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | undefined;
}

const resumeSession = (send: Send, incoming: Incoming, outer: string, user: McpUser) =>
  Effect.gen(function* () {
    const token = yield* readToken(outer);
    // Unknown or someone else's: 404 tells the client to start a new session.
    if (Option.isNone(token) || token.value.u !== user.userId) {
      return new Response(null, { status: 404 });
    }
    if (incoming.method === "DELETE") return new Response(null, { status: 204 });
    const inner = yield* replayInitialize(send, token.value);
    if (Option.isNone(inner)) return new Response(null, { status: 404 });
    const headers = new Headers(incoming.headers);
    headers.set(SESSION_HEADER, inner.value);
    const response = yield* send(headers, incoming.body);
    if (!response.headers.has(SESSION_HEADER)) return new Response(response.body, response);
    return withSessionId(response, outer);
  });

const initializeParams = (body: string) =>
  Schema.decodeUnknownOption(InitializeBody)(body).pipe(
    Option.flatMap((request) => Option.fromNullishOr(request.params)),
    Option.getOrElse(() => ({ capabilities: undefined, clientInfo: undefined })),
  );

const signSession = (user: McpUser, protocol: string, body: string) =>
  Effect.gen(function* () {
    const config = yield* McpConfig;
    const params = initializeParams(body);
    const nonce = yield* Effect.sync(() => crypto.randomUUID());
    const token: SessionToken = {
      u: user.userId,
      v: protocol,
      c: params.capabilities ?? {},
      i: params.clientInfo ?? { name: "unknown", version: "0" },
      n: nonce,
    };
    return yield* Effect.promise(() => signJson(sessionKey(config.sessionSecret), token));
  });

const startSession = (send: Send, incoming: Incoming, user: McpUser) =>
  Effect.gen(function* () {
    const response = yield* send(incoming.headers, incoming.body);
    const started = innerSessionId(response) !== undefined;
    if (!started || incoming.body === undefined) return response;
    const protocol = response.headers.get(PROTOCOL_HEADER) ?? DEFAULT_PROTOCOL;
    const sessionId = yield* signSession(user, protocol, incoming.body);
    return withSessionId(response, sessionId);
  });

export const mcpResponse = (request: Request, user: McpUser) =>
  Effect.gen(function* () {
    const send = yield* openServer(request, user);
    const outer = request.headers.get(SESSION_HEADER);
    const headers = new Headers(request.headers);
    headers.delete(SESSION_HEADER);
    const body = yield* readBody(request);
    const incoming = { method: request.method, headers, body };
    if (outer === null) return yield* startSession(send, incoming, user);
    return yield* resumeSession(send, incoming, outer, user);
  }).pipe(Effect.scoped);
