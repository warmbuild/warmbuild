import { Effect, FileSystem, Option, Array as Arr, Path } from "effect";
import type { TierFile, TierKind } from "./local-tier-eviction.ts";
import { BLOBS, ENTRIES, HANDOFFS, OBJECTS, TEMPORARY } from "./local-store.ts";

export const FILE_CONCURRENCY = 16;

const DIRECTORY_KINDS: ReadonlyArray<readonly [string, TierKind]> = [
  [OBJECTS, "object"],
  [ENTRIES, "entry"],
  [BLOBS, "object"],
  [HANDOFFS, "scratch"],
  [TEMPORARY, "scratch"],
];

const modifiedAt = (info: FileSystem.File.Info) =>
  Option.getOrElse(
    Option.map(info.mtime, (date) => date.getTime()),
    () => 0,
  );

const statFile = (directory: string, name: string, kind: TierKind) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const path = paths.join(directory, name);
    const info = yield* fileSystem.stat(path);
    const file: TierFile = {
      path,
      name,
      kind,
      bytes: Number(info.size),
      usedAt: modifiedAt(info),
    };
    return file;
  }).pipe(Effect.option);

const scanDirectory = (directory: string, kind: TierKind) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    const files = yield* Effect.forEach(names, (name) => statFile(directory, name, kind), {
      concurrency: FILE_CONCURRENCY,
    });
    return Arr.getSomes(files);
  });

export const scanLocalTier = Effect.fn("scanLocalTier")(function* (dir: string) {
  const paths = yield* Path.Path;
  const scanned = yield* Effect.forEach(DIRECTORY_KINDS, ([subdirectory, kind]) =>
    scanDirectory(paths.join(dir, subdirectory), kind),
  );
  return Arr.flatten(scanned);
});

export const markUsed = Effect.fn("markUsed")(function* (
  filePaths: ReadonlyArray<string>,
  now: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const time = new Date(now);
  yield* Effect.forEach(filePaths, (path) => Effect.ignore(fileSystem.utimes(path, time, time)), {
    concurrency: FILE_CONCURRENCY,
    discard: true,
  });
});

export const removeIfUnchanged = (file: TierFile) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* Effect.option(fileSystem.stat(file.path));
    if (Option.isNone(info) || modifiedAt(info.value) !== file.usedAt) return undefined;
    const removed = yield* Effect.option(fileSystem.remove(file.path));
    return Option.isSome(removed) ? file : undefined;
  });
