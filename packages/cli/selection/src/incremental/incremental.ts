import { Effect, Option } from "effect";
import { githubRef } from "@warmbuild/core/environment-variables";
import type { Base } from "../git/base-commit.ts";
import { cacheUrl, passingPushesOf } from "../ci-test-stats.ts";
import { changedBetween, changedPaths, commitTree, headSha } from "../git/git.ts";
import { runAll, select, type Selection, type Tree } from "../select.ts";
import { selectAgainst, selectionOptions } from "../selection-inputs.ts";
import type { TestsFlags } from "../tests-flags.ts";
import { type Baseline, chooseBaseline } from "./baseline.ts";
import { ownDelta } from "./own-delta.ts";
import { pullRequestNumber } from "./pull-request.ts";

const SHORT = 10;

export interface BaselineNote {
  readonly rev: string | null;
  readonly text: string;
}

export interface Chosen {
  readonly selection: Selection;
  readonly base: Base | null;
  readonly note: BaselineNote | null;
}

const fallback = (selection: Selection, base: Base | null, why: string): Chosen => ({
  selection,
  base,
  note: { rev: null, text: `merge base: ${why}` },
});

const passingPushesFor = Effect.fnUntraced(function* (repo: string, options: TestsFlags) {
  if (Option.isSome(options.baseline)) return [options.baseline.value];
  const pr = pullRequestNumber(yield* githubRef);
  if (pr === null) return "this job is not a pull request";
  const url = yield* cacheUrl(Option.getOrUndefined(options.url));
  if (!url) return "no Warmbuild connection to ask which pushes passed";
  const pushes = yield* passingPushesOf(repo, url, pr);
  return pushes ?? "Warmbuild did not answer which pushes passed";
});

const deltaSelection = Effect.fnUntraced(function* (
  repo: string,
  base: Base,
  baseline: Baseline,
  head: Tree,
  always: ReadonlyArray<string>,
  options: TestsFlags,
) {
  const now = yield* changedPaths(repo, base.rev, false);
  const earlier = yield* changedBetween(repo, baseline.mainTip, baseline.rev);
  const differing = yield* changedBetween(repo, baseline.rev, "HEAD");
  const changed = ownDelta({ now, earlier, differing });
  const baselineTree = yield* commitTree(repo, baseline.rev);
  const selectionSettings = yield* selectionOptions(repo, head, always, options);
  return select(baselineTree, head, changed, selectionSettings);
});

// Never more than the merge-base mode: every test file the delta selects, it selects too.
const within = (delta: Selection, mergeBase: Selection) => {
  const allowed = new Set(mergeBase.files.map((file) => file.path));
  return delta.files.every((file) => allowed.has(file.path));
};

export const chooseSelection = Effect.fn("chooseSelection")(function* (
  repo: string,
  base: Base | null,
  head: Tree,
  always: ReadonlyArray<string>,
  options: TestsFlags,
) {
  const mergeBase = base
    ? yield* selectAgainst(repo, base, head, always, options)
    : runAll(head, "no base commit to compare with");
  if (!options.incremental && Option.isNone(options.baseline)) {
    return { selection: mergeBase, base, note: null } satisfies Chosen;
  }
  if (!base) return fallback(mergeBase, base, "there is no base commit");
  if (options.changed) return fallback(mergeBase, base, "uncommitted changes are included");
  const pushes = yield* passingPushesFor(repo, options);
  if (typeof pushes === "string") return fallback(mergeBase, base, pushes);
  const choice = yield* chooseBaseline(repo, yield* headSha(repo), pushes);
  if (!choice.baseline) return fallback(mergeBase, base, choice.why);
  const delta = yield* deltaSelection(repo, base, choice.baseline, head, always, options);
  if (delta.all) return fallback(mergeBase, base, `the delta runs everything: ${delta.reason}`);
  if (!within(delta, mergeBase)) return fallback(mergeBase, base, "the delta selects more");
  const rev = choice.baseline.rev;
  const text = `the last passing push ${rev.slice(0, SHORT)}, ${delta.changed} files changed since`;
  const chosenBase: Base = { rev, how: "last passing push of this pull request" };
  return { selection: delta, base: chosenBase, note: { rev, text } } satisfies Chosen;
});
