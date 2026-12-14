import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { Effect, FileSystem } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { appIntentsMetadata } from "./app-intents-metadata.ts";
import { normalized } from "./mach-o-normalization.ts";
import { metalLibrary } from "./metal-library.ts";
import { sha256 } from "./sha256.ts";

export interface TreeOptions {
  readonly skip?: (relative: string) => boolean;
  readonly workspace?: string;
  readonly memo?: Map<string, string>;
}

const APP_INTENTS_METADATA = /\.appintents\/[^/]+\.(actionsdata|packagedata)$/;

export const contentOf = (path: string, data: Buffer, workspace?: string) => {
  if (path.endsWith(".metallib")) return metalLibrary(data, workspace);
  if (APP_INTENTS_METADATA.test(path)) return Effect.succeed(appIntentsMetadata(data));
  return Effect.succeed(normalized(data));
};

const fileHash = Effect.fnUntraced(function* (path: string, options: TreeOptions) {
  const known = options.memo?.get(path);
  if (known) return known;
  const fileSystem = yield* FileSystem.FileSystem;
  const bytes = yield* fileSystem.readFile(path);
  const content = yield* contentOf(path, Buffer.from(bytes), options.workspace);
  const hash = sha256(content);
  options.memo?.set(path, hash);
  return hash;
});

type TreeEntry = readonly [string, string];

const EXECUTABLE_BITS = 0o111;

const childPath = (relative: string, name: string) => (relative ? `${relative}/${name}` : name);

const walkTree = (
  path: string,
  relative: string,
  options: TreeOptions,
): Effect.Effect<Array<TreeEntry>, PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.lstat(path);
    if (info.type === "SymbolicLink") {
      const destination = yield* fileSystem.readLink(path);
      return [[relative, `link:${destination}`]];
    }
    if (info.type === "File") {
      const executable = info.mode & EXECUTABLE_BITS ? "x" : "-";
      const hash = yield* fileHash(path, options);
      return [[relative, `${executable}${hash}`]];
    }
    if (info.type !== "Directory") return [];
    if (relative && options.skip?.(relative)) return [];
    const names = yield* fileSystem.readDirectory(path);
    const children = yield* Effect.forEach(names.toSorted(), (name) =>
      walkTree(join(path, name), childPath(relative, name), options),
    );
    return children.flat();
  });

export const treeHash = Effect.fn("treeHash")(function* (root: string, options: TreeOptions = {}) {
  const files = yield* walkTree(root, "", options);
  const hash = createHash("sha256");
  for (const [path, value] of files) hash.update(`${path}\0${value}\n`);
  const listed: ReadonlyArray<TreeEntry> = files.length ? files : [[basename(root), "missing"]];
  return { hash: hash.digest("hex"), files: listed };
});
