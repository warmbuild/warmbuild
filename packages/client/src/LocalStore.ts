import { createHash, randomBytes } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Path } from "effect";

// The local tier: everything this build wrote or fetched, so a read-only build can read back its
// own outputs and every object is fetched once. It outlives a server restart; the sweep in
// local-tier-gc.ts keeps it under its size cap.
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
    // The files used since the last call, for the sweep to mark as recently used. Kept in
    // memory, so a hit costs no file system call.
    readonly takeAccessed: Effect.Effect<ReadonlyArray<string>>;
    // Bytes written since the server started: the sweep runs early after a large fill.
    readonly writtenBytes: Effect.Effect<number>;
    // The sweep removed these objects: the next put of one writes it again.
    readonly forget: (hexes: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()("warmbuild/LocalStore") {
  static readonly layer = (dir: string) => Layer.effect(LocalStore, makeLocalStore(dir));
}

export const OBJECTS = "obj";
export const ENTRIES = "kv";
// Payloads handed to Xcode as files; Xcode moves them away.
export const HANDOFFS = "out";
export const TEMPORARY = "tmp";
const SUBDIRECTORIES = [OBJECTS, ENTRIES, HANDOFFS, TEMPORARY] as const;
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
    let accessed = new Set<string>();
    let written = 0;

    const objectPath = (hex: string) => paths.join(dir, OBJECTS, hex);
    const entryPath = (hex: string) => paths.join(dir, ENTRIES, hex);

    const temporaryPath = () => {
      const name = `${process.pid}-${randomBytes(TEMPORARY_NAME_BYTES).toString("hex")}`;
      return paths.join(dir, TEMPORARY, name);
    };

    const countWritten = (bytes: Uint8Array) =>
      Effect.sync(() => {
        written += bytes.length;
      });

    const writeAtomically = (path: string, bytes: Uint8Array) => {
      const temporary = temporaryPath();
      return fileSystem.writeFile(temporary, bytes).pipe(
        Effect.andThen(fileSystem.rename(temporary, path)),
        Effect.andThen(countWritten(bytes)),
        Effect.orDie,
      );
    };

    const markAccessed = (path: string) =>
      Effect.sync(() => {
        accessed.add(path);
      });

    // A plain Uint8Array view of node's Buffer, as the rest of the server expects.
    const read = (path: string) =>
      fileSystem.readFile(path).pipe(
        Effect.map(
          (bytes): Uint8Array | undefined =>
            new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        ),
        Effect.tap(() => markAccessed(path)),
        Effect.orElseSucceed(() => undefined),
      );

    const putObject = (hex: string, bytes: Uint8Array) => {
      if (knownObjects.has(hex)) return markAccessed(objectPath(hex));
      return writeAtomically(objectPath(hex), bytes).pipe(
        Effect.tap(() => Effect.sync(() => knownObjects.add(hex))),
      );
    };

    const hasObject = (hex: string) => {
      if (knownObjects.has(hex)) return Effect.succeed(true);
      return fileSystem.exists(objectPath(hex)).pipe(Effect.orElseSucceed(() => false));
    };

    const writeOut = (blob: Uint8Array) => {
      const name = createHash("sha256").update(blob).digest("hex");
      const path = paths.join(dir, HANDOFFS, name);
      return writeAtomically(path, blob).pipe(Effect.as(path));
    };

    const takeAccessed = Effect.sync(() => {
      const taken = [...accessed];
      accessed = new Set();
      return taken;
    });

    const forget = (hexes: ReadonlyArray<string>) =>
      Effect.sync(() => {
        for (const hex of hexes) knownObjects.delete(hex);
      });

    return {
      dir,
      getObject: (hex: string) => read(objectPath(hex)),
      hasObject,
      putObject,
      getKv: (hex: string) => read(entryPath(hex)),
      putKv: (hex: string, bytes: Uint8Array) => writeAtomically(entryPath(hex), bytes),
      writeOut,
      takeAccessed,
      writtenBytes: Effect.sync(() => written),
      forget,
    };
  }).pipe(Effect.orDie);
