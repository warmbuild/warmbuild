import { Effect, Path } from "effect";
import { readTextIfPresent } from "./files.ts";

export type ReadFile = (path: string) => string | null;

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

// Each further run reads at least one more file, so this loop ends.
export const withCheckoutFiles = <A>(
  root: string,
  likely: ReadonlyArray<string>,
  plan: (read: ReadFile) => A,
) =>
  Effect.gen(function* () {
    const likelyTexts = yield* readAll(root, likely);
    const known = new Map<string, string | null>(likelyTexts);
    for (;;) {
      const outcome = attempt(plan, known);
      if (outcome.missing.length === 0) return outcome.result;
      const missingTexts = yield* readAll(root, outcome.missing);
      for (const [path, text] of missingTexts) known.set(path, text);
    }
  });
