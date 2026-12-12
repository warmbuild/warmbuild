import { createHash, randomBytes } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Path } from "effect";
import { cloneOrCopy, clonesSupported } from "@warmbuild/core/clone-file";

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
    // A payload as a file of its own for Xcode to move away: a clone of the one kept in blob/
    // where the file system can clone, so every worktree's copy shares its blocks.
    readonly writeOut: (blob: Uint8Array) => Effect.Effect<string>;
    // The files used since the last call, for the sweep to mark as recently used. Kept in
    // memory, so a hit costs no file system call.
    readonly takeAccessed: Effect.Effect<ReadonlyArray<string>>;
    // Bytes written since the server started: the sweep runs early after a large fill.
    readonly writtenBytes: Effect.Effect<number>;
    // The sweep removed these objects or blobs: the next put or handoff writes them again.
    readonly forget: (hexes: ReadonlyArray<string>) => Effect.Effect<void>;
  }
>()("warmbuild/LocalStore") {
  static readonly layer = (dir: string) => Layer.effect(LocalStore, makeLocalStore(dir));
}

export const OBJECTS = "obj";
export const ENTRIES = "kv";
// Payloads handed to Xcode as files; Xcode moves them away.
export const HANDOFFS = "out";
// The payloads handed out, by their hash, to clone handoffs from (only where clones work).
export const BLOBS = "blob";
export const TEMPORARY = "tmp";
const SUBDIRECTORIES = [OBJECTS, ENTRIES, HANDOFFS, BLOBS, TEMPORARY] as const;
// Random bytes in a temporary or handoff file's name, so concurrent writes of one id never
// share a file, and two builds taking one payload each move their own.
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
    const clones = yield* clonesSupported(paths.join(dir, TEMPORARY));
    // Objects and blobs are named by their hash, so one written (or found) once never changes.
    const knownObjects = new Set<string>();
    const knownBlobs = new Set<string>();
    let accessed = new Set<string>();
    let written = 0;

    const objectPath = (hex: string) => paths.join(dir, OBJECTS, hex);
    const entryPath = (hex: string) => paths.join(dir, ENTRIES, hex);
    const blobPath = (hex: string) => paths.join(dir, BLOBS, hex);
    const temporaryPath = () => paths.join(dir, TEMPORARY, uniqueSuffix());
    const handoffPath = (hex: string) => paths.join(dir, HANDOFFS, `${hex}-${uniqueSuffix()}`);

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

    // Written once per blob: rewriting it would give later clones blocks of their own.
    const keepBlob = (hex: string, blob: Uint8Array) => {
      if (knownBlobs.has(hex)) return markAccessed(blobPath(hex));
      return fileSystem.exists(blobPath(hex)).pipe(
        Effect.orElseSucceed(() => false),
        Effect.flatMap((found) => (found ? Effect.void : writeAtomically(blobPath(hex), blob))),
        Effect.tap(() => Effect.sync(() => knownBlobs.add(hex))),
      );
    };

    const dropBlob = (hex: string) =>
      Effect.sync(() => {
        knownBlobs.delete(hex);
      });

    // clonefile keeps the source's times: a fresh time keeps the sweep off the handoff until
    // Xcode has moved it.
    const markFresh = (path: string) =>
      Effect.suspend(() => {
        const now = new Date();
        return fileSystem.utimes(path, now, now);
      });

    // A blob the sweep removed meanwhile is written again next time; this handoff is a copy.
    const cloneOut = (hex: string, blob: Uint8Array, handoff: string) =>
      keepBlob(hex, blob).pipe(
        Effect.andThen(cloneOrCopy(blobPath(hex), handoff)),
        Effect.andThen(markFresh(handoff)),
        Effect.catch(() => dropBlob(hex).pipe(Effect.andThen(writeAtomically(handoff, blob)))),
      );

    const writeOut = (blob: Uint8Array) => {
      const hex = createHash("sha256").update(blob).digest("hex");
      const handoff = handoffPath(hex);
      const written = clones ? cloneOut(hex, blob, handoff) : writeAtomically(handoff, blob);
      return written.pipe(Effect.as(handoff));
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
          knownBlobs.delete(hex);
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
