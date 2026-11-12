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
          d1Databases: ["DB"],
          bindings: {
            STAGE: "test",
            SESSION_SECRET: "test-session-secret-0123456789abcdef",
            PUBLIC_URL: "https://web.test",
            CACHE_URL: "https://cache.test",
            MCP_URL: "https://mcp.test",
            ACTION_REF: "owner/repo@test",
            ADMIN_GITHUB_ID: "1",
            GITHUB_CLIENT_ID: "Iv1.test",
            GITHUB_CLIENT_SECRET: "test-client-secret",
            GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
            GITHUB_APP_SLUG: "warmbuild-test",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/setup.ts"] },
  };
});
