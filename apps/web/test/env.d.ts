// A page's source, as Vite's `?raw` import gives it (tests run in workerd, without node:fs).
declare module "*.html?raw" {
  const source: string;
  export default source;
}

declare module "*.yml?raw" {
  const source: string;
  export default source;
}

declare module "*.sh?raw" {
  const source: string;
  export default source;
}

declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("../src/worker.ts");
  }

  // What vitest.config.ts adds for the tests themselves.
  interface Env {
    readonly SESSION_SECRET: string;
    readonly TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}

declare module "*.svg?raw" {
  const source: string;
  export default source;
}
