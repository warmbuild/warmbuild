import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { renderSetup } from "./ui/content/render.ts";
import { guideInputs, renderGuide } from "./ui/guides/render.ts";

const ui = (p: string) => fileURLToPath(new URL(`./ui/${p}`, import.meta.url));

// The setup instructions live in ui/content/setup.ts and are rendered into the static pages.
const setup = (): Plugin => ({ name: "warmbuild-setup", transformIndexHtml: (html) => renderSetup(html) });
// The /guides/ pages: their code blocks (ui/guides/render.ts).
const guides = (): Plugin => ({ name: "warmbuild-guides", transformIndexHtml: (html) => renderGuide(html) });

// The static pages preload Geist's and Geist Mono's latin faces, so the headline is drawn in it from the first frame
// instead of swapping from the fallback and shifting.
const preloadFont = (): Plugin => ({
  name: "warmbuild-preload-font",
  transformIndexHtml: {
    order: "post",
    handler: (_html, ctx) => {
      if (!ctx.bundle || ctx.filename.includes("/app/")) return;
      // Geist for text and Geist Mono for labels and the examples: both are on the first screen.
      const fonts = Object.keys(ctx.bundle).filter((f) => /\/geist-(mono-)?latin-wght-normal-[\w-]+\.woff2$/.test(f));
      return fonts.map((font) => ({ tag: "link", attrs: { rel: "preload", href: `/${font}`, as: "font", type: "font/woff2", crossorigin: "" }, injectTo: "head" as const }));
    },
  },
});

export default defineConfig({
  root: ui(""),
  plugins: [react(), setup(), guides(), preloadFont()],
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    rollupOptions: { input: { landing: ui("index.html"), docs: ui("docs/index.html"), app: ui("app/index.html"), ...guideInputs(ui) } },
  },
  server: {
    host: "0.0.0.0",
    proxy: { "/api": "http://127.0.0.1:8788", "/auth": "http://127.0.0.1:8788", "/setup": "http://127.0.0.1:8788" },
  },
});
