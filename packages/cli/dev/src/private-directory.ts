import { Effect, FileSystem } from "effect";

const OWNER_ONLY_MODE = 0o700;

export const makePrivateDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const options = { recursive: true, mode: OWNER_ONLY_MODE };
    yield* fileSystem.makeDirectory(directory, options).pipe(Effect.orDie);
    // Not ours to change (a WARMBUILD_HOME someone else set up): leave it.
    yield* fileSystem.chmod(directory, OWNER_ONLY_MODE).pipe(Effect.ignore);
  });
