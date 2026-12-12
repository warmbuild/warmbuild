import { Effect, Path } from "effect";
import { readTextIfPresent } from "./files.ts";

// Text files of a checkout for the pure planners (targetIndex, schemeTargets, moduleStructure),
// which take a synchronous `read`. The files are read through the platform FileSystem first; a
// planner that asks for a file not read yet is run again once that file is in.

// A path relative to the checkout → its text, or null when it does not exist or cannot be read.
export type ReadFile = (path: string) => string | null;

// Files read at once; enough to keep the disk busy without opening thousands of files together.
const READ_CONCURRENCY = 16;

const readAll = (root: string, paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const pathService = yield* Path.Path;
    const texts = yield* Effect.forEach(
      paths,
      (path) => readTextIfPresent(pathService.join(root, path)),
      { concurrency: READ_CONCURRENCY },
    );
    return paths.map((path, index) => [path, texts[index] ?? null] as const);
  });

interface Attempt<A> {
  readonly result: A;
  readonly missing: ReadonlyArray<string>;
}

// Runs `plan` with what has been read; a file not read yet reads as absent and is noted.
const attempt = <A>(plan: (read: ReadFile) => A, known: ReadonlyMap<string, string | null>) => {
  const missing = new Set<string>();
  const read: ReadFile = (path) => {
    if (known.has(path)) return known.get(path) ?? null;
    missing.add(path);
    return null;
  };
  const outcome: Attempt<A> = { result: plan(read), missing: [...missing] };
  return outcome;
};

// `plan`'s result once every file it reads has been read. `likely` are read before the first run,
// so most plans run once. Each further run reads at least one more file, so this ends.
export const withCheckoutFiles = <A>(
  root: string,
  likely: ReadonlyArray<string>,
  plan: (read: ReadFile) => A,
) =>
  Effect.gen(function* () {
    const known = new Map<string, string | null>(yield* readAll(root, likely));
    for (;;) {
      const outcome = attempt(plan, known);
      if (outcome.missing.length === 0) return outcome.result;
      for (const [path, text] of yield* readAll(root, outcome.missing)) known.set(path, text);
    }
  });
