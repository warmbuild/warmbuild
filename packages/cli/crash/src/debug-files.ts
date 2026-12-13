import { join } from "node:path";
import { Effect, FileSystem } from "effect";
import { namesIn } from "@warmbuild/core/files";
import { machOUuids } from "./mach-o.ts";

const MAX_FILES = 20_000;
const MAX_SEARCH_DEPTH = 8;
const SKIP = new Set(["Headers", "Modules", "_CodeSignature", "Resources", "PrivateHeaders"]);

interface Candidates {
  readonly binaries: Array<string>;
  readonly dsyms: Array<string>;
  seen: number;
}

const isDirectory = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* Effect.option(fileSystem.stat(path));
    if (info._tag === "None") return undefined;
    return info.value.type === "Directory";
  });

const walkProducts = (
  dir: string,
  depth: number,
  inDsym: boolean,
  names: ReadonlySet<string>,
  found: Candidates,
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (depth > MAX_SEARCH_DEPTH || found.seen > MAX_FILES) return;
    for (const name of yield* namesIn(dir)) {
      found.seen++;
      const path = join(dir, name);
      if (name.endsWith(".dSYM")) {
        yield* walkProducts(join(path, "Contents/Resources/DWARF"), depth + 1, true, names, found);
        continue;
      }
      const directory = yield* isDirectory(path);
      if (directory === undefined) continue;
      if (directory) {
        if (!SKIP.has(name)) yield* walkProducts(path, depth + 1, inDsym, names, found);
      } else if (inDsym) found.dsyms.push(path);
      else if (names.has(name)) found.binaries.push(path);
    }
  });

export const findCandidates = Effect.fn("findCandidates")(function* (
  roots: ReadonlyArray<string>,
  names: ReadonlySet<string>,
) {
  const found: Candidates = { binaries: [], dsyms: [], seen: 0 };
  for (const root of roots) yield* walkProducts(root, 0, false, names, found);
  return { binaries: found.binaries, dsyms: found.dsyms };
});

export interface DebugFiles {
  readonly dsym?: string;
  readonly binary?: string;
}

export const debugFilesByUuid = (dsyms: ReadonlyArray<string>, binaries: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const byUuid = new Map<string, DebugFiles>();
    for (const dsym of dsyms) {
      for (const slice of yield* machOUuids(dsym)) {
        byUuid.set(slice.uuid, { ...byUuid.get(slice.uuid), dsym });
      }
    }
    for (const binary of binaries) {
      for (const slice of yield* machOUuids(binary)) {
        const files = byUuid.get(slice.uuid) ?? {};
        if (!files.binary) byUuid.set(slice.uuid, { ...files, binary });
      }
    }
    return byUuid;
  });
