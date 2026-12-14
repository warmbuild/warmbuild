import { join } from "node:path";
import { Effect, FileSystem, Option } from "effect";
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
    if (Option.isNone(info)) return undefined;
    return info.value.type === "Directory";
  });

interface FileEntry {
  readonly path: string;
  readonly name: string;
}

const recordFile = (
  entry: FileEntry,
  inDsym: boolean,
  names: ReadonlySet<string>,
  found: Candidates,
) => {
  if (inDsym) {
    found.dsyms.push(entry.path);
    return;
  }
  if (names.has(entry.name)) found.binaries.push(entry.path);
};

const walkProducts = (
  dir: string,
  depth: number,
  inDsym: boolean,
  names: ReadonlySet<string>,
  found: Candidates,
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (depth > MAX_SEARCH_DEPTH || found.seen > MAX_FILES) return;
    const entries = yield* namesIn(dir);
    for (const name of entries) {
      found.seen++;
      const path = join(dir, name);
      if (name.endsWith(".dSYM")) {
        yield* walkProducts(join(path, "Contents/Resources/DWARF"), depth + 1, true, names, found);
        continue;
      }
      const directory = yield* isDirectory(path);
      if (directory === undefined) continue;
      if (!directory) {
        recordFile({ path, name }, inDsym, names, found);
        continue;
      }
      if (!SKIP.has(name)) yield* walkProducts(path, depth + 1, inDsym, names, found);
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

export const debugFilesByUuid = Effect.fn("debugFilesByUuid")(function* (
  dsyms: ReadonlyArray<string>,
  binaries: ReadonlyArray<string>,
) {
  const byUuid = new Map<string, DebugFiles>();
  for (const dsym of dsyms) {
    const slices = yield* machOUuids(dsym);
    for (const slice of slices) {
      byUuid.set(slice.uuid, { ...byUuid.get(slice.uuid), dsym });
    }
  }
  for (const binary of binaries) {
    const slices = yield* machOUuids(binary);
    for (const slice of slices) {
      const files = byUuid.get(slice.uuid) ?? {};
      if (!files.binary) byUuid.set(slice.uuid, { ...files, binary });
    }
  }
  return byUuid;
});
