import { join, posix } from "node:path";
import { Clock, Effect } from "effect";
import { exists, readTextIfPresent, writeIfChanged } from "@warmbuild/core/files";
import { INSTALLED_SETTING } from "../dev-xcconfig.ts";
import { includesWarmbuild, LOCAL_NAME } from "./line.ts";
import { appendedOnOwnLine, writeFile } from "./writes.ts";
import { git, readIn, tracked } from "./project-files.ts";

const INCLUDE_SCAN_MAX_AGE_MS = 5 * 60_000;

export const localText = (xcconfig: string) =>
  "// Written by warmbuild on this Mac (git ignores it): the cache settings, while Warmbuild " +
  `runs.\n#include? "${xcconfig}"\n${INSTALLED_SETTING}\n`;

const IGNORE_ENTRIES = new Set([LOCAL_NAME, `/${LOCAL_NAME}`, `**/${LOCAL_NAME}`]);

const ignoresLocal = (exclude: string) =>
  exclude.split("\n").some((line) => IGNORE_ENTRIES.has(line.trim()));

const ignoreLocal = Effect.fnUntraced(function* (checkout: string) {
  const output = yield* git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const common = output?.trim();
  if (!common) return;
  const excludePath = join(common, "info", "exclude");
  const exclude = yield* readTextIfPresent(excludePath);
  const text = exclude ?? "";
  if (ignoresLocal(text)) return;
  const entry = `# Warmbuild's per-Mac include\n${LOCAL_NAME}\n`;
  yield* writeFile(excludePath, appendedOnOwnLine(text, entry));
});

const writeLocalInclude = (checkout: string, file: string, text: string) =>
  writeIfChanged(join(checkout, posix.dirname(file), LOCAL_NAME), text).pipe(Effect.orDie);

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
  yield* Effect.forEach(including, (file) => writeLocalInclude(checkout, file, text));
  return including;
});

export type IncludeScans = Map<string, number>;

const scanDue = (scans: IncludeScans, worktree: string, now: number, maxAgeMs: number) => {
  const at = scans.get(worktree);
  return at === undefined || now - at >= maxAgeMs;
};

const syncWorktree = Effect.fnUntraced(function* (worktree: string, xcconfig: string) {
  const present = yield* exists(worktree);
  if (present) yield* syncLocalIncludes(worktree, xcconfig);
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
  for (const worktree of scans.keys()) {
    if (!worktrees.includes(worktree)) scans.delete(worktree);
  }
});
