import { D1Client } from "@effect/sql-d1";
import { CiReports } from "@warmbuild/backend/CiReports";
import { TenantDirectory } from "@warmbuild/backend/Tenants";
import { TestResults } from "@warmbuild/backend/TestResults";
import { Context, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Activation } from "./Activation.ts";
import { type Env, ExecutionCtx, WorkerEnv } from "./env.ts";
import { DefaultBranch } from "./GitHub.ts";
import { ApiLive } from "./Http.ts";
import { ObjectStore } from "./ObjectStore.ts";
import { GITHUB_ISSUER, JwksSource, Oidc } from "./Oidc.ts";
import { Sessions } from "./Sessions.ts";
import { Usage } from "./Usage.ts";

export interface AppOverrides {
  readonly jwks?: Layer.Layer<JwksSource>;
  readonly defaultBranch?: Layer.Layer<DefaultBranch, never, WorkerEnv>;
  readonly usage?: Layer.Layer<Usage, never, WorkerEnv>;
  readonly issuer?: string;
  readonly tenantTtlMillis?: number;
}

export const makeApp = (env: Env, overrides: AppOverrides = {}) => {
  const envLayer = Layer.succeed(WorkerEnv, env);
  const d1 = D1Client.layer({ db: env.DB }).pipe(Layer.orDie);
  const services = Layer.mergeAll(
    ObjectStore.layer,
    Activation.layer,
    Sessions.layer,
    overrides.usage ?? Usage.layer,
    overrides.defaultBranch ?? DefaultBranch.layer,
    Oidc.layer({
      issuer: overrides.issuer ?? GITHUB_ISSUER,
      audience: env.OIDC_AUDIENCE ?? "warmbuild",
    }).pipe(Layer.provide(overrides.jwks ?? JwksSource.github)),
    TenantDirectory.layer({ ttlMillis: overrides.tenantTtlMillis ?? 60_000 }).pipe(
      Layer.provide(d1),
    ),
    CiReports.layer.pipe(Layer.provide(d1)),
    TestResults.layer.pipe(Layer.provide(d1)),
  ).pipe(Layer.provideMerge(envLayer));

  const app = HttpRouter.toWebHandler(
    ApiLive.pipe(Layer.provide(services), Layer.provide(HttpServer.layerServices)),
    { disableLogger: true },
  );

  return {
    fetch: (request: Request, ctx?: ExecutionContext) =>
      app.handler(
        request,
        Context.make(ExecutionCtx, { waitUntil: (p) => ctx?.waitUntil(p) ?? void p }),
      ),
    dispose: app.dispose,
  };
};
