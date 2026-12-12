import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { copyFile } from "node:fs/promises";
import { Effect, FileSystem, Path } from "effect";

// Effect's FileSystem.copyFile takes no mode, so these call node's copyFile with the FICLONE
// flags, which libuv maps to clonefile on macOS and to the FICLONE ioctl on Linux.

const PROBE_NAME_BYTES = 6;

// Runs per request: no span.
export const cloneOrCopy = (from: string, to: string) =>
  Effect.tryPromise(() => copyFile(from, to, constants.COPYFILE_FICLONE));

const cloneOnly = (from: string, to: string) =>
  Effect.tryPromise(() => copyFile(from, to, constants.COPYFILE_FICLONE_FORCE));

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
