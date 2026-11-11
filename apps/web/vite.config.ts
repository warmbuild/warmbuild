import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const ui = (p: string) => fileURLToPath(new URL(`./ui/${p}`, import.meta.url));

export default defineConfig({
  root: ui(""),
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    rollupOptions: { input: { landing: ui("index.html"), app: ui("app/index.html") } },
  },
  server: {
    host: "0.0.0.0",
    proxy: { "/api": "http://127.0.0.1:8788", "/auth": "http://127.0.0.1:8788", "/setup": "http://127.0.0.1:8788" },
  },
});
