import { Context } from "effect";

// Must match the bindings `alchemy.run.ts` gives the CacheApi Worker.
export interface Env {
  readonly STORE_ENAM: R2Bucket;
  readonly DB: D1Database;
  readonly USAGE?: AnalyticsEngineDataset;
  readonly EVENTS?: AnalyticsEngineDataset;
  readonly STAGE: string;
  readonly SESSION_SECRET: string;
  readonly OIDC_AUDIENCE?: string;
  readonly CACHE_DISABLED?: string;
  readonly GITHUB_APP_ID?: string;
  readonly GITHUB_APP_PRIVATE_KEY?: string;
}

export class WorkerEnv extends Context.Service<WorkerEnv, Env>()("warmbuild/WorkerEnv") {}

export class ExecutionCtx extends Context.Service<
  ExecutionCtx,
  { readonly waitUntil: (p: Promise<unknown>) => void }
>()("warmbuild/ExecutionCtx") {}
