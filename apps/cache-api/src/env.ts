import { Context } from "effect";

// Must match the bindings `alchemy.run.ts` gives the CacheApi Worker.
export interface Env {
  // One bucket per store region, STORE_<REGION> (see ObjectStore.bucketFor).
  readonly STORE_ENAM: R2Bucket;
  readonly DB: D1Database;
  readonly USAGE?: AnalyticsEngineDataset;
  // Product analytics (docs/analytics.md): tenants' first writes and hits.
  readonly EVENTS?: AnalyticsEngineDataset;
  readonly STAGE: string;
  readonly SESSION_SECRET: string;
  readonly OIDC_AUDIENCE?: string;
  // "1" answers every cache request with 503; clients then build without the cache.
  readonly CACHE_DISABLED?: string;
  readonly GITHUB_APP_ID?: string;
  readonly GITHUB_APP_PRIVATE_KEY?: string;
}

export class WorkerEnv extends Context.Service<WorkerEnv, Env>()("warmbuild/WorkerEnv") {}

export class ExecutionCtx extends Context.Service<
  ExecutionCtx,
  { readonly waitUntil: (p: Promise<unknown>) => void }
>()("warmbuild/ExecutionCtx") {}
