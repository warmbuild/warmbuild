import { D1Client } from "@effect/sql-d1";
import { CiReports } from "@warmbuild/backend/CiReports";
import { TestResults } from "@warmbuild/backend/TestResults";
import { sweepQuotas, UsageSource } from "@warmbuild/backend/QuotaSweep";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { type Env, WebEnv } from "./env.ts";
import { GitHub, GitHubApp } from "./GitHub.ts";
import { ApiLive } from "./Http.ts";
import { mcpSignIn } from "./McpSignIn.ts";
import { InviteLinks } from "./InviteLinks.ts";
import { DASHBOARD, finishLogin, inviteVisit, logout, setup, startLogin, webhook } from "./Routes.ts";
import { Store } from "./Store.ts";
import { recheckAccess } from "./TeamAccess.ts";
import { TeamStore } from "./TeamStore.ts";
import { UsageStats } from "./UsageStats.ts";

export interface AppOverrides {
  readonly github?: Layer.Layer<GitHub>;
  readonly githubApp?: Layer.Layer<GitHubApp>;
  readonly stats?: Layer.Layer<UsageStats>;
  readonly usage?: Layer.Layer<UsageSource>;
}

const dataset = (env: Env) => env.USAGE_DATASET ?? `warmbuild_${env.STAGE}_usage`;

export const makeApp = (env: Env, overrides: AppOverrides = {}) => {
  const sql = D1Client.layer({ db: env.DB }).pipe(Layer.orDie);
  const analytics = env.CLOUDFLARE_ACCOUNT_ID && env.ANALYTICS_API_TOKEN
    ? { accountId: env.CLOUDFLARE_ACCOUNT_ID, token: env.ANALYTICS_API_TOKEN, dataset: dataset(env) }
    : undefined;
  const github =
    overrides.github ??
    (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? GitHub.live({ clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET })
      : GitHub.unconfigured);
  const githubApp =
    overrides.githubApp ??
    (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY ? GitHubApp.live({ appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY }) : GitHubApp.unconfigured);
  const team = TeamStore.layer.pipe(Layer.provide(sql));
  const services = Layer.mergeAll(
    Store.layer.pipe(Layer.provide(sql)),
    InviteLinks.layer.pipe(Layer.provide(sql)),
    team,
    githubApp,
    CiReports.layer.pipe(Layer.provide(sql)),
    github,
    overrides.stats ?? (analytics ? UsageStats.analyticsEngine(analytics) : UsageStats.unavailable),
    Layer.succeed(WebEnv, env),
  );

  const api = HttpRouter.toWebHandler(ApiLive.pipe(Layer.provide(services), Layer.provide(HttpServer.layerServices)), {
    disableLogger: true,
  });
  const run = <A, E>(effect: Effect.Effect<A, E, GitHub | Store | InviteLinks>) => Effect.runPromise(effect.pipe(Effect.provide(services), Effect.orDie));

  const fetch = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) return api.handler(request);
    if (request.method === "GET" && (pathname === "/auth/github/login" || pathname === "/auth/github")) return startLogin(env, request);
    if (request.method === "GET" && pathname === "/auth/github/callback") return finishLogin(env, request, run);
    if (pathname === "/auth/logout") return logout(env);
    if (request.method === "GET" && pathname === "/auth/mcp") return mcpSignIn(env, request);
    if (request.method === "GET" && pathname === "/setup") return setup(request);
    if (request.method === "GET" && pathname.startsWith("/r/")) return inviteVisit(env, request, run);
    if (request.method === "POST" && pathname === "/github/webhook") return webhook(env, request, run);
    if (pathname === "/app") return Response.redirect(new URL(DASHBOARD, request.url).toString(), 301);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("not found", { status: 404 });
  };

  const usage = overrides.usage ?? (analytics ? UsageSource.analyticsEngine(analytics) : undefined);
  const prune = Effect.all([
    CiReports.use((r) => r.prune(Date.now())).pipe(Effect.provide(CiReports.layer.pipe(Layer.provide(sql))), Effect.ignore),
    TestResults.use((r) => r.prune(Date.now())).pipe(Effect.provide(TestResults.layer.pipe(Layer.provide(sql))), Effect.ignore),
  ]);
  const sweep = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* prune;
        const access = yield* recheckAccess().pipe(Effect.provide(Layer.mergeAll(team, githubApp)), Effect.orElseSucceed(() => undefined));
        if (access && access.checked > 0) console.log(`access re-check: ${JSON.stringify(access)}`);
        if (usage) return yield* sweepQuotas.pipe(Effect.provide(Layer.mergeAll(usage, sql)));
        return undefined;
      }),
    );

  return { fetch, sweep, dispose: api.dispose };
};
