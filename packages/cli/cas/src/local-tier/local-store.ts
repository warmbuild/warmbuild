import { createHash, randomBytes } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Path } from "effect";

export class LocalStore extends Context.Service<
  LocalStore,
  {
    readonly dir: string;
    readonly getObject: (hex: string) => Effect.Effect<Uint8Array | undefined>;
    readonly hasObject: (hex: string) => Effect.Effect<boolean>;
    readonly putObject: (hex: string, bytes: Uint8Array) => Effect.Effect<void>;
    readonly getKv: (hex: string) => Effect.Effect<Uint8Array | undefined>;
    readonly putKv: (hex: string, bytes: Uint8Array) => Effect.Effect<void>;
    readonly writeOut: (blob: Uint8Array) => Effect.Effect<string>;
    readonly takeAccessed: Effect.Effect<ReadonlyArray<string>>;
    readonly writtenBytes: Effect.Effect<number>;
    readonly forget: (hexes: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()("warmbuild/LocalStore") {
  static readonly layer = (dir: string) => Layer.effect(LocalStore, makeLocalStore(dir));
}

export const OBJECTS = "obj";
export const ENTRIES = "kv";
export const HANDOFFS = "out";
export const TEMPORARY = "tmp";
const SUBDIRECTORIES = [OBJECTS, ENTRIES, HANDOFFS, TEMPORARY] as const;
const UNIQUE_NAME_BYTES = 6;

const uniqueSuffix = () => `${process.pid}-${randomBytes(UNIQUE_NAME_BYTES).toString("hex")}`;

// These run once per compile request: plain FileSystem calls, no spans.
const makeLocalStore = (dir: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    for (const subdirectory of SUBDIRECTORIES) {
      yield* fileSystem.makeDirectory(paths.join(dir, subdirectory), { recursive: true });
    }
    const knownObjects = new Set<string>();
    let accessed = new Set<string>();
    let written = 0;

    const objectPath = (hex: string) => paths.join(dir, OBJECTS, hex);
    const entryPath = (hex: string) => paths.join(dir, ENTRIES, hex);
    const temporaryPath = () => paths.join(dir, TEMPORARY, uniqueSuffix());
    const handoffPath = (hex: string) => paths.join(dir, HANDOFFS, `${hex}-${uniqueSuffix()}`);

    const countWritten = (bytes: Uint8Array) =>
      Effect.sync(() => {
        written += bytes.length;
      });

    const writeAtomically = (path: string, bytes: Uint8Array) => {
      const temporary = temporaryPath();
      return fileSystem
        .writeFile(temporary, bytes)
        .pipe(
          Effect.andThen(fileSystem.rename(temporary, path)),
          Effect.andThen(countWritten(bytes)),
          Effect.orDie,
        );
    };

    const markAccessed = (path: string) =>
      Effect.sync(() => {
        accessed.add(path);
      });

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

    // A clone of one kept copy would not save disk: Xcode copies the handoff into its own
    // on-disk cache (a new inode, blocks of its own) and deletes ours.
    const writeOut = (blob: Uint8Array) => {
      const hex = createHash("sha256").update(blob).digest("hex");
      const handoff = handoffPath(hex);
      return writeAtomically(handoff, blob).pipe(Effect.as(handoff));
    };

    const takeAccessed = Effect.sync(() => {
      const taken = [...accessed];
      accessed = new Set();
      return taken;
    });

    const forget = (hexes: ReadonlyArray<string>) =>
      Effect.sync(() => {
        for (const hex of hexes) {
          knownObjects.delete(hex);
        }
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
