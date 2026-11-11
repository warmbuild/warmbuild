import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(new URL("../../migrations", import.meta.url).pathname);
  return {
    plugins: [
      cloudflareTest({
        main: "./src/worker.ts",
        miniflare: {
          compatibilityDate: "2026-10-01",
          compatibilityFlags: ["nodejs_compat"],
          r2Buckets: ["STORE"],
          d1Databases: ["DB"],
          bindings: { STAGE: "test", TEST_MIGRATIONS: migrations },
        },
      }),
    ],
    test: { include: ["test/**/*.test.ts"] },
  };
});
