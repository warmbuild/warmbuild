import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
  minify: true,
  sourcemap: false,
  legalComments: "eof",
  // The protos travel inside the bundle, so warmbuild.mjs runs as one downloaded file.
  define: {
    __WARMBUILD_PROTOS__: JSON.stringify(
      Object.fromEntries(readdirSync("src/protos").filter((f) => f.endsWith(".proto")).sort().map((f) => [f, readFileSync(`src/protos/${f}`, "utf8")])),
    ),
  },
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

// The GitHub Action runs the bundle from the repository, so a copy of it is committed.
if (process.argv.includes("--action")) {
  const target = "../../action/client";
  rmSync(target, { recursive: true, force: true });
  cpSync("dist", target, { recursive: true });
}
