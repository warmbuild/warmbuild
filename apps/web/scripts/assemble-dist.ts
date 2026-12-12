import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// The Worker serves one tree of static files (alchemy.run.ts): the site's build and the
// dashboard's, merged. Both builds emit the shared fonts under the same hashed names.
const BUILDS = ["../../site/dist", "../../dashboard/dist"].map((dir) =>
  fileURLToPath(new URL(dir, import.meta.url)),
);
const OUT = fileURLToPath(new URL("../dist", import.meta.url));

const filesBelow = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)));

const sameBytes = (left: string, right: string) => readFileSync(left).equals(readFileSync(right));

const copyFile = (build: string, file: string) => {
  const target = join(OUT, file);
  if (existsSync(target) && !sameBytes(join(build, file), target)) {
    throw new Error(`${file}: two builds write it with different contents`);
  }
  cpSync(join(build, file), target);
};

const copyBuild = (build: string) => {
  if (!existsSync(build)) throw new Error(`${build} is missing: build it first`);
  for (const file of filesBelow(build)) copyFile(build, file);
};

rmSync(OUT, { recursive: true, force: true });
for (const build of BUILDS) copyBuild(build);
