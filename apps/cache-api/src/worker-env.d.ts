// Must match the bindings `alchemy.run.ts` gives the CacheApi Worker. Plain values (secrets,
// flags) are not listed: `config.ts` reads them through `ConfigProvider`.
declare namespace Cloudflare {
  interface Env {
    readonly DB: D1Database;
    readonly STORE_ENAM: R2Bucket;
    readonly STORE_WNAM?: R2Bucket;
    readonly STORE_WEUR?: R2Bucket;
    readonly STORE_EEUR?: R2Bucket;
    readonly STORE_APAC?: R2Bucket;
    readonly STORE_OC?: R2Bucket;
    readonly USAGE?: AnalyticsEngineDataset;
    readonly EVENTS?: AnalyticsEngineDataset;
  }
}
