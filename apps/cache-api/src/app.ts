import { CiReports } from "@warmbuild/backend/ci-reports";
import { TenantDirectory } from "@warmbuild/backend/tenants";
import { TestResults } from "@warmbuild/backend/test-results";
import { Context, Layer, type ManagedRuntime } from "effect";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import { Activation } from "./activation.ts";
import { CacheConfig } from "./config.ts";
import { ExecutionCtx } from "./execution-context.ts";
import { DefaultBranch } from "./github.ts";
import { ApiLive } from "./http.ts";
import { ObjectStore } from "./object-store.ts";
import { GITHUB_ISSUER, JwksSource, Oidc } from "./session/oidc.ts";
import { Sessions } from "./session/tokens.ts";
import { Usage } from "./usage.ts";

const TENANT_TTL_MILLIS = 60_000;

export interface AppOverrides {
  readonly jwks?: Layer.Layer<JwksSource>;
  readonly defaultBranch?: Layer.Layer<DefaultBranch>;
  readonly usage?: Layer.Layer<Usage>;
  readonly issuer?: string;
  readonly tenantTtlMillis?: number;
}

const oidcLayer = (overrides: AppOverrides) =>
  Oidc.layer(overrides.issuer ?? GITHUB_ISSUER).pipe(
    Layer.provide(overrides.jwks ?? JwksSource.github),
  );

const servicesLayer = (overrides: AppOverrides) =>
  Layer.mergeAll(
    ObjectStore.layer,
    Activation.layer,
    Sessions.layer,
    overrides.usage ?? Usage.layer,
    overrides.defaultBranch ?? DefaultBranch.layer,
    oidcLayer(overrides),
    TenantDirectory.layer({ ttlMillis: overrides.tenantTtlMillis ?? TENANT_TTL_MILLIS }),
    CiReports.layer,
    TestResults.layer,
  );

// Needs the Worker's bindings (`bindingsLayer`) and a `ConfigProvider` over its plain values.
export const appLayer = (overrides: AppOverrides = {}) =>
  servicesLayer(overrides).pipe(
    Layer.provideMerge(Layer.mergeAll(CacheConfig.layer, FetchHttpClient.layer)),
  );

export type AppServices = Layer.Success<ReturnType<typeof appLayer>>;

export const makeFetch = <E>(runtime: ManagedRuntime.ManagedRuntime<AppServices, E>) => {
  const web = HttpRouter.toWebHandler(
    ApiLive.pipe(
      Layer.provide(Layer.effectContext(runtime.contextEffect)),
      Layer.provide(HttpServer.layerServices),
    ),
    { disableLogger: true },
  );
  return (request: Request, ctx?: ExecutionContext) =>
    ctx ? web.handler(request, Context.make(ExecutionCtx, ctx)) : web.handler(request);
};
