import { defineConfig } from "vite-plus";

// Tests use vitest.config.ts; this file only defines the build: the static tree the Worker serves.
export default defineConfig({
  run: {
    tasks: {
      build: {
        command: "node scripts/assemble-dist.ts",
        dependsOn: ["@warmbuild/site#build", "@warmbuild/dashboard#build"],
      },
    },
  },
});
