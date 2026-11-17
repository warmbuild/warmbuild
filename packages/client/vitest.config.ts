import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The install, login and doctor tests start real processes (node, git, a fake shell). In CI
    // every package's tests share four cores, and those starts alone can pass the default 5 s.
    testTimeout: 30_000,
  },
});
