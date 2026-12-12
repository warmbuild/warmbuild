import { visitOf } from "@warmbuild/backend/events";
import { Effect, Option } from "effect";
import { AssetsBinding } from "../bindings.ts";
import { ProductEvents } from "../product-events.ts";
import { DASHBOARD, webRoute } from "../routes.ts";
import { withTeamRequestNotice } from "../team-requests/route.ts";

const INSTALL_SCRIPT = "/install.sh";

const isCountedPage = (pathname: string) =>
  pathname === "/" || pathname === "/docs" || pathname.startsWith("/docs/");

const acceptsHtml = (request: Request) =>
  (request.headers.get("accept") ?? "").includes("text/html");

// The static pages are files, so the Worker counts their loads on the way to the assets.
const viewOf = (request: Request, pathname: string) => {
  if (pathname === INSTALL_SCRIPT) return Option.some("install_script" as const);
  if (isCountedPage(pathname) && acceptsHtml(request)) return Option.some("page_view" as const);
  return Option.none();
};

const countView = (request: Request, pathname: string) =>
  Effect.gen(function* () {
    const view = viewOf(request, pathname);
    if (Option.isNone(view)) return;
    const events = yield* ProductEvents;
    yield* events.record({ ...visitOf(request), name: view.value });
  });

const serveAsset = (request: Request, pathname: string) =>
  Effect.gen(function* () {
    const assets = yield* AssetsBinding;
    if (Option.isNone(assets)) return new Response("not found", { status: 404 });
    const response = yield* Effect.promise(() => assets.value.fetch(request));
    return pathname === "/" ? withTeamRequestNotice(request, response) : response;
  });

export const assetsFallback = webRoute((request) =>
  Effect.gen(function* () {
    const { pathname } = new URL(request.url);
    if (request.method === "GET") yield* countView(request, pathname);
    return yield* serveAsset(request, pathname);
  }),
);

export const dashboardRedirect = webRoute((request) =>
  Effect.succeed(Response.redirect(new URL(DASHBOARD, request.url).toString(), 301)),
);
