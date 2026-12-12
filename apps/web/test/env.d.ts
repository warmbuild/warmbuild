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
}

declare module "*.svg?raw" {
  const source: string;
  export default source;
}
