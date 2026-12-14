import { Array as Arr, Effect, Schema } from "effect";
import {
  exists,
  readJsonIfPresent,
  realPathIfPresent,
  writeIfChanged,
} from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";
import { repoOf, repoRoot } from "@warmbuild/xcode/worktrees";
import type { DevPaths } from "../dev.ts";

const GIT_TIMEOUT = "10 seconds";

export const gitCheckout = Effect.fn("gitCheckout")(function* (dir: string) {
  const output = yield* outputIfSucceeds("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
    timeout: GIT_TIMEOUT,
  });
  const top = output?.trim();
  return top ? yield* realPathIfPresent(top) : undefined;
});

const ReposFile = Schema.Struct({ repos: Schema.optional(Schema.Array(Schema.Unknown)) });

const rootOfEntry = Effect.fnUntraced(function* (entry: unknown) {
  if (typeof entry !== "string") return undefined;
  const present = yield* exists(entry);
  if (!present) return undefined;
  return yield* repoRoot(entry);
});

// Entries naming a shared git directory (as 1.9.0 wrote them) or a worktree count as their
// repository.
export const readRepos = Effect.fn("readRepos")(function* (paths: DevPaths) {
  const file = yield* readJsonIfPresent(paths.repos, ReposFile);
  const roots = yield* Effect.forEach(file?.repos ?? [], rootOfEntry);
  return Arr.dedupe(roots.filter((root): root is string => root !== undefined));
});

export const linkRepo = Effect.fn("linkRepo")(function* (paths: DevPaths, dir: string) {
  const repo = yield* repoOf(dir);
  if (!repo) return undefined;
  const known = yield* readRepos(paths);
  const repos = known.includes(repo.root) ? known : [...known, repo.root];
  yield* writeIfChanged(paths.repos, JSON.stringify({ repos }, null, 2)).pipe(Effect.orDie);
  return repo;
});
