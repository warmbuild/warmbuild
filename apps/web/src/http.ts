import { WebApi } from "@warmbuild/api";
import { Effect, Layer } from "effect";
import { type HttpServerError, HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AccountLive } from "./account/account.ts";
import { AdminLive } from "./admin/admin.ts";
import { UserAuthLive } from "./api-access.ts";
import { badge } from "./badge/badge.ts";
import { CliLive } from "./cli/cli.ts";
import { finishLogin, logout, setup, startLogin } from "./github/login.ts";
import { webhook } from "./github/webhook.ts";
import { inviteVisit } from "./invite-links/visit.ts";
import { mcpSignIn } from "./mcp-sign-in.ts";
import { webRequest } from "./routes.ts";
import { assetsFallback, dashboardRedirect } from "./site/assets.ts";
import { beacon } from "./site/beacon.ts";
import { TEAM_REQUESTS_PATH, teamRequestRoute } from "./team-requests/route.ts";

const API_PREFIX = "/api/";
const ANY_PATH_BELOW = "/*";

const ApiLive = HttpApiBuilder.layer(WebApi).pipe(
  Layer.provide([AccountLive, AdminLive, CliLive]),
  Layer.provide(UserAuthLive),
);

// What no route takes: an /api path is the API's 404, anything else a static file.
const notRouted = Effect.gen(function* () {
  const request = yield* webRequest;
  if (new URL(request.url).pathname.startsWith(API_PREFIX)) {
    return HttpServerResponse.empty({ status: 404 });
  }
  return yield* assetsFallback;
});

type Method = "*" | "GET" | "POST";

const pathAnswers = (path: string, pathname: string) =>
  path.endsWith(ANY_PATH_BELOW) ? pathname.startsWith(path.slice(0, -1)) : pathname === path;

const answers = (method: Method, path: string, request: Request) =>
  (method === "*" || request.method === method) && pathAnswers(path, new URL(request.url).pathname);

// The router forgives trailing and repeated slashes and `;` parameters, and serves HEAD with GET
// routes, all for the API's sake. A page answers only at its exact path and method; any other
// request it matched goes where no route takes it.
const page = <E, R>(
  method: Method,
  path: HttpRouter.PathInput,
  route: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  HttpRouter.add(
    method,
    path,
    Effect.gen(function* () {
      const request = yield* webRequest;
      if (answers(method, path, request)) return yield* route;
      return yield* notRouted;
    }),
  );

const PageRoutes = Layer.mergeAll(
  page("*", "/api/e", beacon),
  page("*", TEAM_REQUESTS_PATH, teamRequestRoute),
  page("GET", "/auth/github/login", startLogin),
  page("GET", "/auth/github", startLogin),
  page("GET", "/auth/github/callback", finishLogin),
  page("*", "/auth/logout", logout),
  page("GET", "/auth/mcp", mcpSignIn),
  page("GET", "/setup", setup),
  page("GET", "/r/*", inviteVisit),
  page("POST", "/github/webhook", webhook),
  page("GET", "/badge/*", badge),
  page("*", "/app", dashboardRedirect),
);

const RoutesLive = Layer.mergeAll(ApiLive, PageRoutes).pipe(
  Layer.provide(HttpServer.layerServices),
);

const orNotRouted = (error: HttpServerError.HttpServerError) =>
  error.reason._tag === "RouteNotFound" ? notRouted : Effect.fail(error);

const withNotRoutedFallback = <R>(
  http: Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError.HttpServerError, R>,
) => http.pipe(Effect.catchTag("HttpServerError", orNotRouted));

export const webHttp = HttpRouter.toHttpEffect(RoutesLive).pipe(Effect.map(withNotRoutedFallback));
