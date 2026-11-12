import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { renderSetup } from "./ui/content/render.ts";

const ui = (p: string) => fileURLToPath(new URL(`./ui/${p}`, import.meta.url));

// The setup instructions live in ui/content/setup.ts and are rendered into the static pages.
const setup = (): Plugin => ({ name: "warmbuild-setup", transformIndexHtml: (html) => renderSetup(html) });

export default defineConfig({
  root: ui(""),
  plugins: [react(), setup()],
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    rollupOptions: { input: { landing: ui("index.html"), docs: ui("docs/index.html"), app: ui("app/index.html") } },
  },
  server: {
    host: "0.0.0.0",
    proxy: { "/api": "http://127.0.0.1:8788", "/auth": "http://127.0.0.1:8788", "/setup": "http://127.0.0.1:8788" },
  },
});
