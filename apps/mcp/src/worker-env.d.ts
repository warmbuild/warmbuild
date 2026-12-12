// Must match the bindings `alchemy.run.ts` gives the Mcp Worker. Plain values are read through
// `ConfigProvider` in `config.ts`.
declare namespace Cloudflare {
  interface Env {
    readonly DB: D1Database;
  }
}
