import { Effect } from "effect";
import { gitIfSucceeds, gitSucceeds } from "../git/git-command.ts";

export interface Baseline {
  readonly rev: string;
  readonly mainTip: string;
  readonly pullRequestHead: string;
}

export type BaselineChoice =
  | { readonly baseline: Baseline; readonly why?: undefined }
  | { readonly baseline?: undefined; readonly why: string };

const HISTORY_DEPTH = 100;
const SHORT = 10;

const none = (why: string): BaselineChoice => ({ why });

const hasCommit = (repo: string, rev: string) =>
  gitSucceeds(repo, ["cat-file", "-e", `${rev}^{commit}`]);

// A pull request's job runs on a merge commit: parents are the base branch's tip and the
// pull request's head.
const mergeParents = Effect.fnUntraced(function* (repo: string, rev: string) {
  const output = yield* gitIfSucceeds(repo, ["rev-list", "--parents", "-n", "1", rev]);
  const [, mainTip, pullRequestHead] = (output ?? "").trim().split(" ");
  if (!mainTip || !pullRequestHead) return null;
  const present = yield* Effect.all([hasCommit(repo, mainTip), hasCommit(repo, pullRequestHead)]);
  return present.every(Boolean) ? { mainTip, pullRequestHead } : null;
});

const parentsWithFetch = Effect.fnUntraced(function* (repo: string, rev: string) {
  const known = yield* mergeParents(repo, rev);
  if (known) return known;
  yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--depth=2", "origin", rev]);
  return yield* mergeParents(repo, rev);
});

const isAncestor = Effect.fnUntraced(function* (repo: string, ancestor: string, of: string) {
  if (ancestor === of) return true;
  const isAncestorArgs = ["merge-base", "--is-ancestor", ancestor, of];
  if (yield* gitSucceeds(repo, isAncestorArgs)) return true;
  yield* gitIfSucceeds(repo, ["fetch", "--no-tags", `--deepen=${HISTORY_DEPTH}`, "origin", of]);
  return yield* gitSucceeds(repo, isAncestorArgs);
});

// The newest passing push other than this one, when it can be compared with this push.
export const chooseBaseline = Effect.fn("chooseBaseline")(function* (
  repo: string,
  head: string,
  passingPushes: ReadonlyArray<string>,
) {
  const [candidate] = passingPushes.filter((sha) => sha !== head);
  if (!candidate) return none("no earlier push of this pull request has passed its tests");
  const name = candidate.slice(0, SHORT);
  const parents = yield* parentsWithFetch(repo, candidate);
  if (!parents) return none(`the baseline ${name} is unknown here or is not a merge commit`);
  const current = yield* mergeParents(repo, head);
  if (!current) return none("this push is not a merge commit of a pull request");
  const connected = yield* isAncestor(repo, parents.pullRequestHead, current.pullRequestHead);
  if (!connected) return none(`the baseline ${name} is not an ancestor of this push`);
  return { baseline: { rev: candidate, ...parents } } satisfies BaselineChoice;
});
