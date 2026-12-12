import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      test: {
        command: "vp test",
        cache: {
          // Vite writes and deletes .vite-temp while it loads a config, so it is never an input.
          input: [{ auto: true }, { pattern: "!**/node_modules/.vite-temp/**", base: "workspace" }],
        },
      },
    },
  },
});
