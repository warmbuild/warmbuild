import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

type Method = "*" | "GET" | "POST";

// The Web Request the Worker received; the OAuth provider's helpers and the MCP server read it.
export const webRequest = HttpServerRequest.HttpServerRequest.use((request) =>
  HttpServerRequest.toWeb(request).pipe(Effect.orDie),
);

// Handlers answer with Web Responses (see oauth/pages.ts); `raw` passes them through unchanged.
export const webRoute = <E, R>(
  method: Method,
  path: HttpRouter.PathInput,
  handler: Effect.Effect<Response, E, R>,
) =>
  HttpRouter.add(
    method,
    path,
    Effect.map(handler, (response) => HttpServerResponse.raw(response)),
  );
