import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { copyFile } from "node:fs/promises";
import { Effect, FileSystem, Path } from "effect";

// Copy-on-write file copies: clonefile(2) on APFS, a reflink on btrfs and XFS. A clone shares
// the source's blocks until one side is written, so N clones of a blob cost about one copy, and
// writing to a clone never changes the source (unlike a hardlink).
//
// Effect's FileSystem.copyFile takes no mode, so these call node's copyFile with the FICLONE
// flags, which libuv maps to clonefile on macOS and to the FICLONE ioctl on Linux.

// Random bytes in the probe's name, so two servers probing one directory never share a file.
const PROBE_NAME_BYTES = 6;

// A clone when the file system can, else a plain copy. Runs per request: no span.
export const cloneOrCopy = (from: string, to: string) =>
  Effect.tryPromise(() => copyFile(from, to, constants.COPYFILE_FICLONE));

// A clone or a failure, never a full copy.
const cloneOnly = (from: string, to: string) =>
  Effect.tryPromise(() => copyFile(from, to, constants.COPYFILE_FICLONE_FORCE));

// Whether files in `dir` can be cloned: worth keeping a source to clone from only then. Probes
// with two small files that it removes again.
export const clonesSupported = Effect.fn("clonesSupported")(function* (dir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const name = `clone-probe-${process.pid}-${randomBytes(PROBE_NAME_BYTES).toString("hex")}`;
  const source = paths.join(dir, name);
  const clone = `${source}-clone`;
  const probe = fileSystem.writeFileString(source, "warmbuild").pipe(
    Effect.andThen(cloneOnly(source, clone)),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  const remove = (path: string) => fileSystem.remove(path, { force: true });
  const cleanUp = Effect.ignore(Effect.all([remove(source), remove(clone)]));
  return yield* Effect.ensuring(probe, cleanUp);
});
