import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { seoHead } from "@warmbuild/content/seo";

// The dashboard is served at /app/, so its page stays at app/index.html below this root. apps/web
// combines this build with the site's into the tree the Worker serves.
const fromRoot = (file: string) => fileURLToPath(new URL(`./${file}`, import.meta.url));

// Keeps the dashboard out of search indexes (@warmbuild/content/seo).
const seo = (): Plugin => ({
  name: "warmbuild-seo",
  transformIndexHtml: {
    order: "post",
    handler: (html, ctx) => html.replace("</head>", `${seoHead(html, ctx.path)}</head>`),
  },
});

export default defineConfig({
  root: fromRoot(""),
  publicDir: false,
  plugins: [react(), seo()],
  build: {
    outDir: fromRoot("dist"),
    emptyOutDir: true,
    rolldownOptions: {
      input: { app: fromRoot("app/index.html") },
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
