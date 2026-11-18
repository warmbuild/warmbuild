import { createHash, randomBytes } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Path } from "effect";

// The local tier: everything this build wrote or fetched, so a read-only build can read back its
// own outputs and every object is fetched once. It outlives a server restart.
export class LocalStore extends Context.Service<
  LocalStore,
  {
    readonly dir: string;
    readonly getObject: (hex: string) => Effect.Effect<Uint8Array | undefined>;
    readonly hasObject: (hex: string) => Effect.Effect<boolean>;
    readonly putObject: (hex: string, bytes: Uint8Array) => Effect.Effect<void>;
    readonly getKv: (hex: string) => Effect.Effect<Uint8Array | undefined>;
    readonly putKv: (hex: string, bytes: Uint8Array) => Effect.Effect<void>;
    // A payload as a file for Xcode to take, named by its hash.
    readonly writeOut: (blob: Uint8Array) => Effect.Effect<string>;
  }
>()("warmbuild/LocalStore") {
  static readonly layer = (dir: string) => Layer.effect(LocalStore, makeLocalStore(dir));
}

const SUBDIRECTORIES = ["obj", "kv", "out", "tmp"] as const;
// Random bytes in a temporary file's name, so concurrent writes of one id never share a file.
const TEMPORARY_NAME_BYTES = 6;

// These run once per compile request: plain FileSystem calls, no spans.
const makeLocalStore = (dir: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    for (const subdirectory of SUBDIRECTORIES) {
      yield* fileSystem.makeDirectory(paths.join(dir, subdirectory), { recursive: true });
    }
    // Objects are named by their hash, so one written (or found) once never changes.
    const knownObjects = new Set<string>();

    const temporaryPath = () => {
      const name = `${process.pid}-${randomBytes(TEMPORARY_NAME_BYTES).toString("hex")}`;
      return paths.join(dir, "tmp", name);
    };

    const writeAtomically = (path: string, bytes: Uint8Array) => {
      const temporary = temporaryPath();
      return fileSystem
        .writeFile(temporary, bytes)
        .pipe(Effect.andThen(fileSystem.rename(temporary, path)), Effect.orDie);
    };

    // A plain Uint8Array view of node's Buffer, as the rest of the server expects.
    const read = (path: string) =>
      fileSystem.readFile(path).pipe(
        Effect.map(
          (bytes): Uint8Array | undefined =>
            new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        ),
        Effect.orElseSucceed(() => undefined),
      );

    const putObject = (hex: string, bytes: Uint8Array) => {
      if (knownObjects.has(hex)) return Effect.void;
      return writeAtomically(paths.join(dir, "obj", hex), bytes).pipe(
        Effect.tap(() => Effect.sync(() => knownObjects.add(hex))),
      );
    };

    const hasObject = (hex: string) => {
      if (knownObjects.has(hex)) return Effect.succeed(true);
      return fileSystem.exists(paths.join(dir, "obj", hex)).pipe(Effect.orElseSucceed(() => false));
    };

    const writeOut = (blob: Uint8Array) => {
      const path = paths.join(dir, "out", createHash("sha256").update(blob).digest("hex"));
      return writeAtomically(path, blob).pipe(Effect.as(path));
    };

    return {
      dir,
      getObject: (hex: string) => read(paths.join(dir, "obj", hex)),
      hasObject,
      putObject,
      getKv: (hex: string) => read(paths.join(dir, "kv", hex)),
      putKv: (hex: string, bytes: Uint8Array) => writeAtomically(paths.join(dir, "kv", hex), bytes),
      writeOut,
    };
  }).pipe(Effect.orDie);
