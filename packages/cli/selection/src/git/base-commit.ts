import { Effect } from "effect";
import { githubBaseRef, githubSha } from "@warmbuild/core/environment-variables";
import { gitIfSucceeds } from "./git-command.ts";

export interface Base {
  readonly rev: string;
  readonly how: string;
}

const DEFAULT_BRANCHES = ["origin/main", "origin/master"];

const lines = (text: string) => text.split("\n").filter(Boolean);

const hasCommit = (repo: string, rev: string) =>
  gitIfSucceeds(repo, ["cat-file", "-e", `${rev}^{commit}`]).pipe(
    Effect.map((output) => output !== null),
  );

const mergeBase = (repo: string, ref: string) =>
  gitIfSucceeds(repo, ["merge-base", ref, "HEAD"]).pipe(
    Effect.map((output) => output?.trim() || null),
  );

const fetchIfMissing = Effect.fnUntraced(function* (repo: string, rev: string) {
  const present = yield* hasCommit(repo, rev);
  if (present) return;
  yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--depth=1", "origin", rev]);
});

export const explicitBase = Effect.fn("explicitBase")(function* (repo: string, explicit: string) {
  yield* fetchIfMissing(repo, explicit);
  const base = yield* mergeBase(repo, explicit);
  if (base) return { rev: base, how: `merge base with ${explicit}` };
  const present = yield* hasCommit(repo, explicit);
  if (present) return { rev: explicit, how: explicit };
  return null;
});

const headParents = (repo: string) =>
  Effect.gen(function* () {
    const output = yield* gitIfSucceeds(repo, ["rev-list", "--parents", "-n", "1", "HEAD"]);
    return (
      lines(output ?? "")[0]
        ?.split(" ")
        .slice(1) ?? []
    );
  });

const firstParentIsHere = (repo: string, parents: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (parents.length < 2) return false;
    return yield* hasCommit(repo, parents[0]!);
  });

// actions/checkout fetches one commit; the merge commit's parents come with one more.
const mergeCommitParents = Effect.fnUntraced(function* (repo: string) {
  const parents = yield* headParents(repo);
  const parentIsHere = yield* firstParentIsHere(repo, parents);
  if (parentIsHere) return parents;
  const sha = yield* githubSha;
  yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--deepen=1", "origin", sha ?? "HEAD"]);
  return yield* headParents(repo);
});

const baseRefMergeBase = Effect.fnUntraced(function* (repo: string) {
  const baseRef = yield* githubBaseRef;
  if (!baseRef) return null;
  yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--deepen=50", "origin", baseRef]);
  const base = yield* mergeBase(repo, `origin/${baseRef}`);
  return base ? { rev: base, how: `merge base with origin/${baseRef}` } : null;
});

export const pullRequestBase = Effect.fn("pullRequestBase")(function* (repo: string) {
  const parents = yield* mergeCommitParents(repo);
  const parentIsHere = yield* firstParentIsHere(repo, parents);
  if (parentIsHere) return { rev: parents[0]!, how: "the pull request's base branch" };
  return yield* baseRefMergeBase(repo);
});

export const defaultBranchBase = (repo: string) =>
  Effect.gen(function* () {
    const originHead = ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"];
    const symbolic = yield* gitIfSucceeds(repo, originHead);
    const head = symbolic?.trim().replace(/^refs\/remotes\//, "");
    for (const ref of [head, ...DEFAULT_BRANCHES]) {
      if (!ref) continue;
      const base = yield* mergeBase(repo, ref);
      if (base) return { rev: base, how: `merge base with ${ref}` };
    }
    return null;
  });
