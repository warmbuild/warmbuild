import { D1Client } from "@effect/sql-d1";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { TestResults } from "@warmbuild/backend/test-results";
import { sweepQuotas, UsageSource } from "@warmbuild/backend/quota-sweep";
import { BEACON_EVENTS, type EventName, recordEvent, visitOf } from "@warmbuild/backend/events";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { type Env, WebEnv } from "./env.ts";
import { GitHub, GitHubApp } from "./github.ts";
import { ApiLive } from "./http.ts";
import { mcpSignIn } from "./mcp-sign-in.ts";
import { GrowthSource } from "./growth.ts";
import { InviteLinks } from "./invite-links.ts";
import {
  DASHBOARD,
  finishLogin,
  inviteVisit,
  logout,
  setup,
  startLogin,
  webhook,
} from "./routes.ts";
import { Store } from "./store.ts";
import { recheckAccess } from "./team-access.ts";
import { TeamStore } from "./team-store.ts";
import { badgeResponse, RepositoryUsage } from "./repository-badge.ts";
import {
  TEAM_REQUESTS_PATH,
  teamRequestRoute,
  withTeamRequestNotice,
} from "./team-request-route.ts";
import { TeamRequests } from "./team-requests.ts";
import { UsageStats } from "./usage-stats.ts";

export interface AppOverrides {
  readonly github?: Layer.Layer<GitHub>;
  readonly githubApp?: Layer.Layer<GitHubApp>;
  readonly stats?: Layer.Layer<UsageStats>;
  readonly usage?: Layer.Layer<UsageSource>;
  readonly growth?: Layer.Layer<GrowthSource>;
  readonly repositoryUsage?: Layer.Layer<RepositoryUsage>;
}

// The Workers cache of this zone; absent outside workerd.
const edgeCache = () => (typeof caches === "undefined" ? undefined : caches.default);

// The landing page and the docs (alchemy.run.ts sends them through the Worker first) and the
// install script. Only HTML page loads count as views, not the assets they pull in.
const countView = (env: Env, request: Request, pathname: string) => {
  if (pathname === "/install.sh")
    return recordEvent(env.EVENTS, { ...visitOf(request), name: "install_script" });
  const page = pathname === "/" || pathname === "/docs" || pathname.startsWith("/docs/");
  if (page && (request.headers.get("accept") ?? "").includes("text/html"))
    recordEvent(env.EVENTS, { ...visitOf(request), name: "page_view" });
};

// POST /api/e: a page's own events (BEACON_EVENTS, e.g. the install command copied), sent with
// navigator.sendBeacon. No cookies are read; the page's URL comes from the Referer.
const beacon = async (env: Env, request: Request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const text = (await request.text()).slice(0, 1024);
  let name: unknown;
  try {
    name = (JSON.parse(text) as { name?: unknown }).name;
  } catch {
    name = undefined;
  }
  if (typeof name !== "string" || !BEACON_EVENTS.has(name))
    return new Response("unknown event", { status: 400 });
  const visit = visitOf(request);
  let path = "";
  try {
    path = new URL(request.headers.get("referer") ?? "").pathname;
  } catch {
    path = "";
  }
  recordEvent(env.EVENTS, { ...visit, referrer: "", path, name: name as EventName });
  return new Response(null, { status: 204 });
};

// The static files; the landing page shows the notice for a Team plan request posted without
// script (team-request-route.ts).
const serveAsset = async (env: Env, request: Request, pathname: string) => {
  if (!env.ASSETS) return new Response("not found", { status: 404 });
  const response = await env.ASSETS.fetch(request);
  return pathname === "/" ? withTeamRequestNotice(request, response) : response;
};

const dataset = (env: Env) => env.USAGE_DATASET ?? `warmbuild_${env.STAGE}_usage`;

export const makeApp = (env: Env, overrides: AppOverrides = {}) => {
  const sql = D1Client.layer({ db: env.DB }).pipe(Layer.orDie);
  const analytics =
    env.CLOUDFLARE_ACCOUNT_ID && env.ANALYTICS_API_TOKEN
      ? {
          accountId: env.CLOUDFLARE_ACCOUNT_ID,
          token: env.ANALYTICS_API_TOKEN,
          dataset: dataset(env),
        }
      : undefined;
  const github =
    overrides.github ??
    (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? GitHub.live({ clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET })
      : GitHub.unconfigured);
  const githubApp =
    overrides.githubApp ??
    (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY
      ? GitHubApp.live({ appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY })
      : GitHubApp.unconfigured);
  const team = TeamStore.layer.pipe(Layer.provide(sql));
  const services = Layer.mergeAll(
    Store.layer.pipe(Layer.provide(sql)),
    InviteLinks.layer.pipe(Layer.provide(sql)),
    TeamRequests.layer.pipe(Layer.provide(sql)),
    team,
    githubApp,
    CiReports.layer.pipe(Layer.provide(sql)),
    github,
    overrides.stats ?? (analytics ? UsageStats.analyticsEngine(analytics) : UsageStats.unavailable),
    overrides.growth ??
      (analytics
        ? GrowthSource.analyticsEngine({
            accountId: analytics.accountId,
            token: analytics.token,
            usage: analytics.dataset,
            events: env.EVENTS_DATASET ?? `warmbuild_${env.STAGE}_events`,
          })
        : GrowthSource.unavailable),
    sql,
    Layer.succeed(WebEnv, env),
  );

  const api = HttpRouter.toWebHandler(
    ApiLive.pipe(Layer.provide(services), Layer.provide(HttpServer.layerServices)),
    {
      disableLogger: true,
    },
  );
  const repositoryUsage = Effect.runSync(
    Effect.gen(function* () {
      return yield* RepositoryUsage;
    }).pipe(
      Effect.provide(
        overrides.repositoryUsage ??
          (analytics ? RepositoryUsage.analyticsEngine(analytics) : RepositoryUsage.unavailable),
      ),
    ),
  );
  const teamRequest = (request: Request) =>
    Effect.runPromise(teamRequestRoute(request).pipe(Effect.provide(services)));
  const run = <A, E>(effect: Effect.Effect<A, E, GitHub | Store | InviteLinks | WebEnv>) =>
    Effect.runPromise(effect.pipe(Effect.provide(services), Effect.orDie));

  const fetch = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/e") return beacon(env, request);
    if (pathname === TEAM_REQUESTS_PATH) return teamRequest(request);
    if (pathname.startsWith("/api/")) return api.handler(request);
    if (
      request.method === "GET" &&
      (pathname === "/auth/github/login" || pathname === "/auth/github")
    )
      return startLogin(env, request);
    if (request.method === "GET" && pathname === "/auth/github/callback")
      return finishLogin(env, request, run);
    if (pathname === "/auth/logout") return logout(env);
    if (request.method === "GET" && pathname === "/auth/mcp") return mcpSignIn(env, request);
    if (request.method === "GET" && pathname === "/setup") return setup(request);
    if (request.method === "GET" && pathname.startsWith("/r/"))
      return inviteVisit(env, request, run);
    if (request.method === "POST" && pathname === "/github/webhook")
      return webhook(env, request, run);
    if (request.method === "GET" && pathname.startsWith("/badge/")) {
      return badgeResponse(request, repositoryUsage, edgeCache());
    }
    if (pathname === "/app")
      return Response.redirect(new URL(DASHBOARD, request.url).toString(), 301);
    if (request.method === "GET") countView(env, request, pathname);
    return serveAsset(env, request, pathname);
  };

  const usage = overrides.usage ?? (analytics ? UsageSource.analyticsEngine(analytics) : undefined);
  const prune = Effect.all([
    CiReports.use((r) => r.prune(Date.now())).pipe(
      Effect.provide(CiReports.layer.pipe(Layer.provide(sql))),
      Effect.ignore,
    ),
    TestResults.use((r) => r.prune(Date.now())).pipe(
      Effect.provide(TestResults.layer.pipe(Layer.provide(sql))),
      Effect.ignore,
    ),
  ]);
  const sweep = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* prune;
        const access = yield* recheckAccess().pipe(
          Effect.provide(Layer.mergeAll(team, githubApp)),
          Effect.orElseSucceed(() => undefined),
        );
        if (access && access.checked > 0) console.log(`access re-check: ${JSON.stringify(access)}`);
        if (usage) return yield* sweepQuotas.pipe(Effect.provide(Layer.mergeAll(usage, sql)));
        return undefined;
      }),
    );

  return { fetch, sweep, dispose: api.dispose };
};
