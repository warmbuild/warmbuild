import { cpSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

// Vitest also loads this file from the workspace root, so paths resolve from here, not the cwd.
const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const protos = path("../cas/src/protos");
const dist = path("./dist");
// `build:binary` bundles the input of the single binary (scripts/build-binary.sh): a Node single
// executable application runs only CommonJS, and its `require` already loads node's modules.
const forBinary = process.env.WARMBUILD_BINARY === "1";
const bundleFormat = forBinary
  ? { outDir: path("./dist-binary"), format: "cjs" as const }
  : {
      outDir: dist,
      format: "esm" as const,
      // The bundled CommonJS dependencies (grpc-js, protobufjs) call `require`, which ESM lacks.
      banner: {
        js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
      },
    };

const protoFiles = readdirSync(protos)
  .filter((f) => f.endsWith(".proto"))
  .sort();

export default defineConfig({
  test: {
    // The install, login and doctor tests start real processes (node, git, a fake shell). In CI
    // every package's tests share four cores, and those starts alone can pass the default 5 s.
    testTimeout: 30_000,
  },
  // `vp pack` bundles the CLI into one ESM file, dist/warmbuild.mjs, that runs on Node 20 and later.
  pack: {
    entry: { warmbuild: path("./src/main.ts") },
    ...bundleFormat,
    platform: "node",
    target: "node20",
    minify: true,
    sourcemap: false,
    dts: false,
    hash: false,
    // Every dependency goes into the bundle, so the file runs without node_modules.
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
    outputOptions: { codeSplitting: false },
    // The protos travel inside the bundle, so warmbuild.mjs runs as one downloaded file.
    define: {
      __WARMBUILD_PROTOS__: JSON.stringify(
        Object.fromEntries(protoFiles.map((f) => [f, readFileSync(`${protos}/${f}`, "utf8")])),
      ),
    },
    copy: [{ from: protos, to: dist }],
    hooks: {
      // The GitHub Action runs the bundle from the repository, so `build:action` commits a copy of it.
      "build:done": () => {
        if (process.env.WARMBUILD_ACTION !== "1") return;
        const target = path("../../action/client");
        rmSync(target, { recursive: true, force: true });
        cpSync(dist, target, { recursive: true });
      },
    },
  },
});
