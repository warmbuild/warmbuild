import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export const DASHBOARD = "/app/";

// The Worker's own Request: `cf`, the assets binding and HTMLRewriter all need it.
export const webRequest = HttpServerRequest.HttpServerRequest.pipe(
  Effect.flatMap((request) => HttpServerRequest.toWeb(request)),
  Effect.orDie,
);

// Routes outside the HttpApi build a Web Response and send it as is, so its headers and cookies go
// out exactly as written.
export const webRoute = <R>(handle: (request: Request) => Effect.Effect<Response, never, R>) =>
  webRequest.pipe(
    Effect.flatMap(handle),
    Effect.map((response) => HttpServerResponse.raw(response)),
  );

export const searchParam = (request: Request, name: string) =>
  new URL(request.url).searchParams.get(name);

// A path on this site only. Browsers read `/\host` and `/<tab>/host` as `//host`, so the value is
// parsed the way they parse it and must stay on the origin it was resolved against.
export const NEXT_BASE = "https://next.invalid";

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
