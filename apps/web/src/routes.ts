import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export const DASHBOARD = "/app/";

// The Worker's own Request: `cf`, the assets binding and HTMLRewriter all need it.
export const webRequest = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return yield* HttpServerRequest.toWeb(request);
}).pipe(Effect.orDie);

// Routes outside the HttpApi build a Web Response and send it as is, so its headers and cookies go
// out exactly as written.
export const webRoute = <R>(handle: (request: Request) => Effect.Effect<Response, never, R>) =>
  Effect.gen(function* () {
    const request = yield* webRequest;
    const response = yield* handle(request);
    return HttpServerResponse.raw(response);
  });

export const searchParam = (request: Request, name: string) =>
  new URL(request.url).searchParams.get(name);

// A path on this site only. Browsers read `/\host` and `/<tab>/host` as `//host`, so the value is
// parsed the way they parse it and must stay on the origin it was resolved against.
export const NEXT_BASE = "https://next.invalid";

// oxlint-disable-next-line no-control-regex -- rejecting control characters is the point
const BACKSLASH_OR_CONTROL = /[\\\u0000-\u001f\u007f]/;

const isPlainPath = (next: string) =>
  next.startsWith("/") && !BACKSLASH_OR_CONTROL.test(next) && URL.canParse(next, NEXT_BASE);

export const safeNext = (next: string | null) => {
  if (!next || !isPlainPath(next)) return DASHBOARD;
  const url = new URL(next, NEXT_BASE);
  return url.origin === NEXT_BASE ? url.pathname + url.search + url.hash : DASHBOARD;
};
