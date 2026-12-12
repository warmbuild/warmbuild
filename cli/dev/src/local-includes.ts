import { join, posix } from "node:path";
import { Clock, Effect } from "effect";
import { exists, readTextIfPresent, writeIfChanged } from "@warmbuild/core/files";
import { INSTALLED_SETTING } from "./dev-xcconfig.ts";
import { includesWarmbuild, LOCAL_NAME } from "./include-line.ts";
import { appendedOnOwnLine, writeFile } from "./include-writes.ts";
import { git, readIn, tracked } from "./project-files.ts";

const INCLUDE_SCAN_MAX_AGE_MS = 5 * 60_000;

export const localText = (xcconfig: string) =>
  "// Written by warmbuild on this Mac (git ignores it): the cache settings, while Warmbuild " +
  `runs.\n#include? "${xcconfig}"\n${INSTALLED_SETTING}\n`;

const IGNORE_ENTRIES = new Set([LOCAL_NAME, `/${LOCAL_NAME}`, `**/${LOCAL_NAME}`]);

const ignoresLocal = (exclude: string) =>
  exclude.split("\n").some((line) => IGNORE_ENTRIES.has(line.trim()));

const ignoreLocal = (checkout: string) =>
  Effect.gen(function* () {
    const output = yield* git(checkout, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const common = output?.trim();
    if (!common) return;
    const excludePath = join(common, "info", "exclude");
    const text = (yield* readTextIfPresent(excludePath)) ?? "";
    if (ignoresLocal(text)) return;
    const entry = `# Warmbuild's per-Mac include\n${LOCAL_NAME}\n`;
    yield* writeFile(excludePath, appendedOnOwnLine(text, entry));
  });

export const syncLocalIncludes = Effect.fn("syncLocalIncludes")(function* (
  checkout: string,
  xcconfig: string,
) {
  const xcconfigs = yield* tracked(checkout, ["*.xcconfig"]);
  const texts = yield* Effect.forEach(xcconfigs, (file) => readIn(checkout, file));
  const including = xcconfigs.filter((_, index) => includesWarmbuild(texts[index]));
  if (including.length === 0) return [];
  yield* ignoreLocal(checkout);
  const text = localText(xcconfig);
  yield* Effect.forEach(including, (file) =>
    writeIfChanged(join(checkout, posix.dirname(file), LOCAL_NAME), text).pipe(Effect.orDie),
  );
  return including;
});

export type IncludeScans = Map<string, number>;

const scanDue = (scans: IncludeScans, worktree: string, now: number, maxAgeMs: number) => {
  const at = scans.get(worktree);
  return at === undefined || now - at >= maxAgeMs;
};

const syncWorktree = (worktree: string, xcconfig: string) =>
  Effect.gen(function* () {
    if (yield* exists(worktree)) yield* syncLocalIncludes(worktree, xcconfig);
  });

export const syncLinkedIncludes = Effect.fn("syncLinkedIncludes")(function* (
  worktrees: ReadonlyArray<string>,
  xcconfig: string,
  scans: IncludeScans,
  maxAgeMs: number = INCLUDE_SCAN_MAX_AGE_MS,
) {
  const now = yield* Clock.currentTimeMillis;
  const due = worktrees.filter((worktree) => scanDue(scans, worktree, now, maxAgeMs));
  for (const worktree of due) scans.set(worktree, now);
  yield* Effect.forEach(due, (worktree) => syncWorktree(worktree, xcconfig));
  for (const worktree of [...scans.keys()]) {
    if (!worktrees.includes(worktree)) scans.delete(worktree);
  }
});
