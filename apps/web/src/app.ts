import { D1Client } from "@effect/sql-d1";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { UsageSource } from "@warmbuild/backend/quota-sweep";
import { TestResults } from "@warmbuild/backend/test-results";
import { Context, Effect, Layer, Option, type Scope } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpEffect,
  type HttpServerRequest,
  type HttpServerResponse,
} from "effect/http";
import { RepositoryUsage } from "./badge/badge.ts";
import { DatabaseBinding } from "./bindings.ts";
import { WebConfig } from "./config.ts";
import { GitHub, GitHubApp } from "./github/github.ts";
import { GrowthSource } from "./growth.ts";
import { webHttp } from "./http.ts";
import { InviteLinks } from "./invite-links/invite-links.ts";
import { ProductEvents } from "./product-events.ts";
import { Store } from "./store/store.ts";
import { TeamStore } from "./team/team-store.ts";
import { TeamRequestNotifier } from "./team-requests/email.ts";
import { TeamRequests } from "./team-requests/team-requests.ts";
import { UsageStats } from "./usage-stats.ts";

export interface AppOverrides {
  readonly github?: Layer.Layer<GitHub>;
  readonly githubApp?: Layer.Layer<GitHubApp>;
  readonly stats?: Layer.Layer<UsageStats>;
  readonly usage?: Layer.Layer<UsageSource>;
  readonly growth?: Layer.Layer<GrowthSource>;
  readonly repositoryUsage?: Layer.Layer<RepositoryUsage>;
}

const SqlLive = Layer.unwrap(DatabaseBinding.useSync((db) => D1Client.layer({ db }))).pipe(
  Layer.orDie,
);

const StoresLive = Layer.mergeAll(
  Store.layer,
  InviteLinks.layer,
  TeamRequests.layer,
  TeamStore.layer,
  CiReports.layer,
  TestResults.layer,
).pipe(Layer.provideMerge(SqlLive));

// Without Analytics Engine there is no usage to sweep quotas against, so nothing provides it.
const UsageSourceLive = Layer.unwrap(
  WebConfig.useSync(({ analytics }) =>
    Option.match(analytics, {
      onNone: () => Layer.empty,
      onSome: (config) =>
        UsageSource.analyticsEngine({
          accountId: config.accountId,
          token: config.token,
          dataset: config.usageDataset,
        }),
    }),
  ),
);

// GitHub and Cloudflare get no `traceparent` or `b3` headers: nothing on their side reads them.
const OutboundHttpLive = Layer.merge(
  FetchHttpClient.layer,
  Layer.succeed(HttpClient.TracerPropagationEnabled, false),
);

const integrationsLive = (overrides: AppOverrides) =>
  Layer.mergeAll(
    overrides.github ?? GitHub.layer,
    overrides.githubApp ?? GitHubApp.layer,
    overrides.stats ?? UsageStats.layer,
    overrides.growth ?? GrowthSource.layer,
    overrides.repositoryUsage ?? RepositoryUsage.layer,
    overrides.usage ?? UsageSourceLive,
    ProductEvents.layer,
    TeamRequestNotifier.layer,
  ).pipe(Layer.provideMerge(OutboundHttpLive));

type ServedBy<R> = Exclude<R, Scope.Scope | HttpServerRequest.HttpServerRequest>;

const webHandlerFor = <E, R>(http: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  Effect.map(Effect.context<ServedBy<R>>(), (context) =>
    HttpEffect.toWebHandlerWith<ServedBy<R>, R>(context)(http),
  );

export class WebHandler extends Context.Service<
  WebHandler,
  (request: Request) => Promise<Response>
>()("warmbuild/WebHandler") {
  static readonly layer = Layer.effect(WebHandler, webHttp.pipe(Effect.flatMap(webHandlerFor)));
}

export const makeAppLayer = (overrides: AppOverrides = {}) =>
  WebHandler.layer.pipe(
    Layer.provideMerge(integrationsLive(overrides)),
    Layer.provideMerge(StoresLive),
    Layer.provideMerge(WebConfig.layer),
  );
