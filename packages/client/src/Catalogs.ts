import type { AssetCatalog } from "@warmbuild/api/CiReport";
import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { extname, join, relative } from "node:path";

// Directories that never hold a project's own asset catalogs, or hold too many files to walk.
const SKIP = new Set([".git", "node_modules", "DerivedData", "Pods", "Carthage", ".build", "build", ".swiftpm", "SourcePackages", ".turbo"]);

const list = (dir: string): Array<Dirent> => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

const size = (path: string) => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

// Every directory below `root` whose name ends with `suffix`, not looking inside them.
export const findDirs = (root: string, suffix: string, options: { maxDepth: number; skip?: ReadonlySet<string>; limit?: number }): Array<string> => {
  const out: Array<string> = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= (options.limit ?? 200)) return;
    for (const e of list(dir)) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const path = join(dir, e.name);
      if (e.name.endsWith(suffix)) out.push(path);
      else if (depth < options.maxDepth && !(options.skip ?? SKIP).has(e.name)) walk(path, depth + 1);
    }
  };
  walk(root, 0);
  return out;
};

const contents = (dir: string): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(dir, "Contents.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
};

// Counts what actool has to do for one catalog: image sets, their vector files, and those with
// "Preserve Vector Data" (rendered at every size the catalog asks for).
export const scanCatalog = (catalog: string, root: string): AssetCatalog => {
  let images = 0;
  let svg = 0;
  let pdf = 0;
  let vectorPreserved = 0;
  let bytes = 0;
  const walk = (dir: string, inheritedVector: boolean, depth: number) => {
    for (const e of list(dir)) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth > 12) continue;
        if (e.name.endsWith(".imageset") || e.name.endsWith(".symbolset")) {
          images++;
          const meta = contents(path) as { properties?: { "preserves-vector-representation"?: boolean } };
          const preserved = meta.properties?.["preserves-vector-representation"] === true || inheritedVector;
          let vector = false;
          for (const f of list(path)) {
            if (!f.isFile()) continue;
            const ext = extname(f.name).toLowerCase();
            bytes += size(join(path, f.name));
            if (ext === ".svg") (svg++, (vector = true));
            if (ext === ".pdf") (pdf++, (vector = true));
          }
          if (preserved && vector) vectorPreserved++;
        } else {
          walk(path, inheritedVector, depth + 1);
        }
      } else if (e.isFile() && e.name !== "Contents.json") {
        bytes += size(path);
      }
    }
  };
  walk(catalog, false, 0);
  return { path: relative(root, catalog).slice(0, 300), images, svg, pdf, vectorPreserved, bytes };
};

export const scanCatalogs = (workspace: string): Array<AssetCatalog> =>
  findDirs(workspace, ".xcassets", { maxDepth: 8, limit: 50 }).map((c) => scanCatalog(c, workspace));

// Compiled catalogs (Assets.car) in the build products under `productsDirs`.
export const findCars = (productsDirs: ReadonlyArray<string>): Array<{ product: string; bytes: number }> => {
  const out = new Map<string, number>();
  for (const dir of productsDirs) {
    for (const bundle of [...findDirs(dir, ".app", { maxDepth: 3, skip: new Set(), limit: 30 }), ...findDirs(dir, ".appex", { maxDepth: 6, skip: new Set(), limit: 30 })]) {
      const car = size(join(bundle, "Assets.car"));
      const name = bundle.split("/").pop()!;
      if (car > 0) out.set(name, Math.max(out.get(name) ?? 0, car));
    }
  }
  return [...out].map(([product, bytes]) => ({ product, bytes })).slice(0, 50);
};
