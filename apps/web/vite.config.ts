import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { llmsFullTxt, llmsTxt, renderLanding, sitemapXml } from "./ui/content/landing.ts";
import { docsInputs } from "./ui/content/docs-pages.ts";
import { renderSetup } from "./ui/content/render.ts";
import { guideInputs, renderGuide } from "./ui/guides/render.ts";

const ui = (p: string) => fileURLToPath(new URL(`./ui/${p}`, import.meta.url));

// The setup instructions live in ui/content/setup.ts and are rendered into the static pages.
const setup = (): Plugin => ({ name: "warmbuild-setup", transformIndexHtml: (html) => renderSetup(html) });
// The /guides/ pages: their code blocks (ui/guides/render.ts).
const guides = (): Plugin => ({ name: "warmbuild-guides", transformIndexHtml: (html) => renderGuide(html) });

// Pricing, the FAQ and JSON-LD come from ui/content and are rendered into the landing page, and the
// same data writes /llms.txt, /llms-full.txt and /sitemap.xml, so agents and crawlers read what people read.
const textFiles = { "llms.txt": llmsTxt, "llms-full.txt": llmsFullTxt, "sitemap.xml": sitemapXml } as const;
const landing = (): Plugin => ({
  name: "warmbuild-landing",
  transformIndexHtml: { order: "pre", handler: (html, ctx) => (ctx.filename.endsWith("/ui/index.html") ? renderLanding(html) : html) },
  generateBundle() {
    for (const [fileName, text] of Object.entries(textFiles)) this.emitFile({ type: "asset", fileName, source: text() });
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const text = textFiles[req.url?.slice(1) as keyof typeof textFiles];
      if (!text) return next();
      res.setHeader("content-type", req.url!.endsWith(".xml") ? "application/xml" : "text/plain; charset=utf-8");
      res.end(text());
    });
  },
});

// The static pages preload the faces their first screen is drawn in, so text is set in them from the
// first frame instead of swapping from the fallback. The landing page has its own three (see
// ui/landing/fonts.css); /docs/ and /guides/ use Geist and Geist Mono.
const LANDING_FONTS = /\/(bricolage-display|instrument-text|martian-mono)-[\w-]+\.woff2$/;
const GEIST_FONTS = /\/geist-(mono-)?latin-wght-normal-[\w-]+\.woff2$/;

const fontsFor = (page: string) => {
  if (page.endsWith("/ui/index.html")) return LANDING_FONTS;
  return GEIST_FONTS;
};

const preloadFont = (): Plugin => ({
  name: "warmbuild-preload-font",
  transformIndexHtml: {
    order: "post",
    handler: (_html, ctx) => {
      if (!ctx.bundle || ctx.filename.includes("/app/")) return;
      const pattern = fontsFor(ctx.filename);
      const fonts = Object.keys(ctx.bundle).filter((file) => pattern.test(`/${file}`));
      return fonts.map((font) => ({
        tag: "link",
        attrs: {
          rel: "preload",
          href: `/${font}`,
          as: "font",
          type: "font/woff2",
          crossorigin: "",
        },
        injectTo: "head" as const,
      }));
    },
  },
});

export default defineConfig({
  root: ui(""),
  plugins: [react(), landing(), setup(), guides(), preloadFont()],
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    rollupOptions: { input: { landing: ui("index.html"), ...docsInputs(ui), app: ui("app/index.html"), ...guideInputs(ui) } },
  },
  server: {
    host: "0.0.0.0",
    proxy: { "/api": "http://127.0.0.1:8788", "/auth": "http://127.0.0.1:8788", "/setup": "http://127.0.0.1:8788" },
  },
});
