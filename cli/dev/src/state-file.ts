import { Effect } from "effect";
import { writeAtomic } from "@warmbuild/core/files";

export const writeState = (path: string, text: string) =>
  writeAtomic(path, text).pipe(Effect.orDie);
