import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { agentPrompt } from "./ui/content/agent-prompt.ts";
import { llmsFullTxt, llmsTxt, renderLanding, sitemapXml } from "./ui/content/landing/landing.ts";
import { AGENT_DOCS_PAGES, DOCS_PAGES, docsInputs, docsPath } from "./ui/content/docs-pages.ts";
import { CHECKUP_PATH, GUIDE_PAGES, guidePath } from "./ui/content/guides.ts";
import { pageMarkdown } from "./ui/content/markdown/markdown.ts";
import { seoHead } from "./ui/content/seo.ts";
import { SITE } from "./ui/content/setup.ts";
import { renderSetup } from "./ui/content/render.ts";
import { guideInputs, renderGuide } from "./ui/guides/render.ts";

const ui = (p: string) => fileURLToPath(new URL(`./ui/${p}`, import.meta.url));

// The setup instructions live in ui/content/setup.ts and are rendered into the static pages.
const setup = (): Plugin => ({
  name: "warmbuild-setup",
  transformIndexHtml: (html) => renderSetup(html),
});
// The /guides/ pages: their code blocks (ui/guides/render.ts).
const guides = (): Plugin => ({
  name: "warmbuild-guides",
  transformIndexHtml: (html) => renderGuide(html),
});

// Pricing, the FAQ and JSON-LD come from ui/content and are rendered into the landing page, and the
// same data writes /llms.txt, /llms-full.txt and /sitemap.xml, so agents and crawlers read what people read.
const textFiles = {
  "llms.txt": llmsTxt,
  "llms-full.txt": llmsFullTxt,
  "sitemap.xml": sitemapXml,
  "prompt.txt": agentPrompt,
} as const;
const landing = (): Plugin => ({
  name: "warmbuild-landing",
  transformIndexHtml: {
    order: "pre",
    handler: (html, ctx) => (ctx.filename.endsWith("/ui/index.html") ? renderLanding(html) : html),
  },
  generateBundle() {
    for (const [fileName, text] of Object.entries(textFiles))
      this.emitFile({ type: "asset", fileName, source: text() });
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const text = textFiles[req.url?.slice(1) as keyof typeof textFiles];
      if (!text) return next();
      res.setHeader(
        "content-type",
        req.url!.endsWith(".xml") ? "application/xml" : "text/plain; charset=utf-8",
      );
      res.end(text());
    });
  },
});

// Open Graph, Twitter cards, the Markdown alternate and the docs' JSON-LD, filled in from each
// page's own title, description and address (ui/content/seo.ts). After the other transforms, so
// the landing page's placeholders are already its text.
const seo = (): Plugin => ({
  name: "warmbuild-seo",
  transformIndexHtml: {
    order: "post",
    handler: (html, ctx) => html.replace("</head>", `${seoHead(html, ctx.filename)}</head>`),
  },
});

const outDir = fileURLToPath(new URL("./dist", import.meta.url));

/** The built page at an address, as Markdown; undefined when the bundle has no such page. */
const builtMarkdown = (
  bundle: Record<string, { type: string; source?: unknown }>,
  path: string,
) => {
  const file = bundle[`${path.slice(1)}index.html`];
  if (file?.type !== "asset" || typeof file.source !== "string") return undefined;
  return pageMarkdown(file.source, SITE);
};

const writeOut = (fileName: string, text: string) => {
  const target = join(outDir, fileName);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
};

// Every docs page and guide also as Markdown at <address>index.md, for agents, and all of them in
// /llms-full.txt. Written once the HTML is final, because the twins are made from it.
const GUIDE_PATHS = ["/guides/", ...GUIDE_PAGES.map(guidePath)];
const TWIN_PAGES = [...DOCS_PAGES.map(docsPath), ...GUIDE_PATHS, CHECKUP_PATH];
const AGENT_PAGES = new Set([...AGENT_DOCS_PAGES.map(docsPath), ...GUIDE_PATHS]);
const markdownTwins = (): Plugin => ({
  name: "warmbuild-markdown-twins",
  apply: "build",
  writeBundle(_options, bundle) {
    const pages = TWIN_PAGES.flatMap((path) => {
      const markdown = builtMarkdown(bundle, path);
      return markdown === undefined ? [] : [{ path, markdown }];
    });
    for (const page of pages) writeOut(`${page.path.slice(1)}index.md`, page.markdown);
    writeOut("llms-full.txt", llmsFullTxt(pages.filter((page) => AGENT_PAGES.has(page.path))));
  },
});

// The static pages preload the faces their first screen is drawn in, so text is set in them from the
// first frame instead of swapping from the fallback. Every page is set in Instrument Sans
// (ui/landing/fonts.css; Bricolage there is only for the OG image); the landing page adds Martian
// Mono, /docs/ and /guides/ Geist Mono.
const LANDING_FONTS = /\/(instrument-text|martian-mono)-[\w-]+\.woff2$/;
const DOCS_FONTS = /\/(instrument-text-[\w-]+|geist-mono-latin-wght-normal-[\w-]+)\.woff2$/;

const fontsFor = (page: string) => {
  if (page.endsWith("/ui/index.html")) return LANDING_FONTS;
  return DOCS_FONTS;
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
  plugins: [react(), landing(), setup(), guides(), preloadFont(), seo(), markdownTwins()],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        landing: ui("index.html"),
        ...docsInputs(ui),
        app: ui("app/index.html"),
        checkup: ui("checkup/index.html"),
        ...guideInputs(ui),
      },
    },
  },
  server: {
    host: "0.0.0.0",
    proxy: {
      "/api": "http://127.0.0.1:8788",
      "/auth": "http://127.0.0.1:8788",
      "/setup": "http://127.0.0.1:8788",
    },
  },
});
