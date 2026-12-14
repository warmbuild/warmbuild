import { extname, join, relative } from "node:path";
import type { AssetCatalog } from "@warmbuild/api/ci-report/ci-report";
import { Effect, FileSystem, Option, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";

const SKIP = new Set([
  ".git",
  "node_modules",
  "DerivedData",
  "Pods",
  "Carthage",
  ".build",
  "build",
  ".swiftpm",
  "SourcePackages",
  ".turbo",
]);
const DEFAULT_FOUND_LIMIT = 200;
const MAX_CATALOG_DEPTH = 12;
const MAX_CATALOG_SEARCH_DEPTH = 8;
const MAX_CATALOGS = 50;
const MAX_APP_DEPTH = 3;
const MAX_APPEX_DEPTH = 6;
const MAX_BUNDLES_PER_KIND = 30;
const MAX_CARS = 50;
const PATH_CHARS = 300;
const NOTHING_SKIPPED: ReadonlySet<string> = new Set();

type Entry = FileSystem.DirectoryEntry;

const entriesOf = (dir: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem
      .readDirectoryEntries(dir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<Entry> => []));
  });

const sizeOf = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* Effect.option(fileSystem.stat(path));
    return Option.isSome(info) ? Number(info.value.size) : 0;
  });

export interface FindOptions {
  readonly maxDepth: number;
  readonly skip?: ReadonlySet<string>;
  readonly limit?: number;
}

export const findDirs = Effect.fn("findDirs")(function* (
  root: string,
  suffix: string,
  options: FindOptions,
) {
  const found: Array<string> = [];
  const limit = options.limit ?? DEFAULT_FOUND_LIMIT;
  const skip = options.skip ?? SKIP;
  const walk = (dir: string, depth: number): Effect.Effect<void, never, FileSystem.FileSystem> =>
    Effect.gen(function* () {
      if (found.length >= limit) return;
      const entries = yield* entriesOf(dir);
      for (const entry of entries) {
        if (entry.type !== "Directory") continue;
        const path = join(dir, entry.name);
        if (entry.name.endsWith(suffix)) found.push(path);
        else if (depth < options.maxDepth && !skip.has(entry.name)) yield* walk(path, depth + 1);
      }
    });
  yield* walk(root, 0);
  return found;
});

const ImageSetContents = Schema.Struct({
  properties: Schema.optional(
    Schema.Struct({ "preserves-vector-representation": Schema.optional(Schema.Boolean) }),
  ),
});

// "Preserve Vector Data": actool renders the vector file at every size the catalog asks for.
const preservesVectors = (imageSet: string) =>
  Effect.map(
    readJsonIfPresent(join(imageSet, "Contents.json"), ImageSetContents),
    (contents) => contents?.properties?.["preserves-vector-representation"] === true,
  );

interface CatalogCounts {
  images: number;
  svg: number;
  pdf: number;
  vectorPreserved: number;
  bytes: number;
}

const isImageSet = (name: string) => name.endsWith(".imageset") || name.endsWith(".symbolset");

const countImageSet = (imageSet: string, counts: CatalogCounts) =>
  Effect.gen(function* () {
    counts.images++;
    const preserved = yield* preservesVectors(imageSet);
    let vector = false;
    const files = yield* entriesOf(imageSet);
    for (const file of files) {
      if (file.type !== "File") continue;
      const size = yield* sizeOf(join(imageSet, file.name));
      counts.bytes += size;
      const extension = extname(file.name).toLowerCase();
      if (extension === ".svg") counts.svg++;
      if (extension === ".pdf") counts.pdf++;
      if (extension === ".svg" || extension === ".pdf") vector = true;
    }
    if (preserved && vector) counts.vectorPreserved++;
  });

const countFolder = (
  dir: string,
  depth: number,
  counts: CatalogCounts,
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const entries = yield* entriesOf(dir);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.type === "Directory") {
        if (depth > MAX_CATALOG_DEPTH) continue;
        if (isImageSet(entry.name)) yield* countImageSet(path, counts);
        else yield* countFolder(path, depth + 1, counts);
      } else if (entry.type === "File" && entry.name !== "Contents.json") {
        const size = yield* sizeOf(path);
        counts.bytes += size;
      }
    }
  });

export const scanCatalog = Effect.fn("scanCatalog")(function* (catalog: string, root: string) {
  const counts: CatalogCounts = { images: 0, svg: 0, pdf: 0, vectorPreserved: 0, bytes: 0 };
  yield* countFolder(catalog, 0, counts);
  const scanned: AssetCatalog = { path: relative(root, catalog).slice(0, PATH_CHARS), ...counts };
  return scanned;
});

export const scanCatalogs = Effect.fn("scanCatalogs")(function* (workspace: string) {
  const catalogs = yield* findDirs(workspace, ".xcassets", {
    maxDepth: MAX_CATALOG_SEARCH_DEPTH,
    limit: MAX_CATALOGS,
  });
  return yield* Effect.forEach(catalogs, (catalog) => scanCatalog(catalog, workspace));
});

const bundlesIn = (productsDir: string) =>
  Effect.gen(function* () {
    const apps = yield* findDirs(productsDir, ".app", {
      maxDepth: MAX_APP_DEPTH,
      skip: NOTHING_SKIPPED,
      limit: MAX_BUNDLES_PER_KIND,
    });
    const extensions = yield* findDirs(productsDir, ".appex", {
      maxDepth: MAX_APPEX_DEPTH,
      skip: NOTHING_SKIPPED,
      limit: MAX_BUNDLES_PER_KIND,
    });
    return [...apps, ...extensions];
  });

export const findCars = Effect.fn("findCars")(function* (productsDirs: ReadonlyArray<string>) {
  const biggest = new Map<string, number>();
  for (const productsDir of productsDirs) {
    const bundles = yield* bundlesIn(productsDir);
    for (const bundle of bundles) {
      const bytes = yield* sizeOf(join(bundle, "Assets.car"));
      const product = bundle.split("/").pop()!;
      if (bytes > 0) biggest.set(product, Math.max(biggest.get(product) ?? 0, bytes));
    }
  }
  return [...biggest].map(([product, bytes]) => ({ product, bytes })).slice(0, MAX_CARS);
});
