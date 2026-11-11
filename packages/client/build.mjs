import { cpSync, mkdirSync } from "node:fs";
import { build } from "esbuild";

mkdirSync("dist/protos", { recursive: true });
cpSync("src/protos", "dist/protos", { recursive: true });
await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/warmbuild.mjs",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  minify: false,
  sourcemap: false,
  legalComments: "eof",
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
