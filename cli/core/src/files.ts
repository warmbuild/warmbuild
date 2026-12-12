import { Effect, FileSystem, Option, Path, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";

export const readTextIfPresent = (
  path: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const text = yield* Effect.option(fileSystem.readFileString(path));
    return Option.getOrUndefined(text);
  });

export const readBytesIfPresent = (
  path: string,
): Effect.Effect<Uint8Array | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bytes = yield* Effect.option(fileSystem.readFile(path));
    return Option.getOrUndefined(bytes);
  });

const parseJson = (text: string): Option.Option<unknown> => {
  try {
    return Option.some(JSON.parse(text));
  } catch {
    return Option.none();
  }
};

export const readJsonIfPresent = <S extends Schema.Top & { readonly DecodingServices: never }>(
  path: string,
  schema: S,
): Effect.Effect<S["Type"] | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const text = yield* readTextIfPresent(path);
    const json = text === undefined ? Option.none() : parseJson(text);
    if (Option.isNone(json)) return undefined;
    const decoded = yield* Effect.option(Schema.decodeUnknownEffect(schema)(json.value));
    return Option.getOrUndefined(decoded);
  });

export interface WriteOptions {
  readonly mode?: number;
}

// The temporary name carries the pid: two processes writing the same file do not share one.
export const writeAtomic = (
  path: string,
  contents: string | Uint8Array,
  options: WriteOptions = {},
): Effect.Effect<void, PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    yield* fileSystem.makeDirectory(paths.dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    const writeOptions = options.mode === undefined ? {} : { mode: options.mode };
    if (typeof contents === "string") {
      yield* fileSystem.writeFileString(temporary, contents, writeOptions);
    } else {
      yield* fileSystem.writeFile(temporary, contents, writeOptions);
    }
    yield* fileSystem.rename(temporary, path);
  });

export const writeIfChanged = (
  path: string,
  contents: string,
): Effect.Effect<boolean, PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const current = yield* readTextIfPresent(path);
    if (current === contents) return false;
    yield* writeAtomic(path, contents);
    return true;
  });

export const exists = (path: string): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  });

export const removeIfPresent = (path: string): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.ignore(fileSystem.remove(path, { force: true }));
  });

export const realPathIfPresent = (
  path: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const real = yield* Effect.option(fileSystem.realPath(path));
    return Option.getOrUndefined(real);
  });

export const modifiedAt = (path: string): Effect.Effect<number, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* Effect.option(fileSystem.stat(path));
    if (Option.isNone(info)) return 0;
    return Option.match(info.value.mtime, { onNone: () => 0, onSome: (date) => date.getTime() });
  });

export const namesIn = (
  dir: string,
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  });
