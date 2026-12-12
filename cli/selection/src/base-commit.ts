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

export const explicitBase = (repo: string, explicit: string) =>
  Effect.gen(function* () {
    if (!(yield* hasCommit(repo, explicit))) {
      yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--depth=1", "origin", explicit]);
    }
    const base = yield* mergeBase(repo, explicit);
    if (base) return { rev: base, how: `merge base with ${explicit}` };
    if (yield* hasCommit(repo, explicit)) return { rev: explicit, how: explicit };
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

export const pullRequestBase = (repo: string) =>
  Effect.gen(function* () {
    let parents = yield* headParents(repo);
    if (!(yield* firstParentIsHere(repo, parents))) {
      // actions/checkout fetches one commit; the merge commit's parents come with one more.
      const sha = (yield* githubSha) ?? "HEAD";
      yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--deepen=1", "origin", sha]);
      parents = yield* headParents(repo);
    }
    if (yield* firstParentIsHere(repo, parents)) {
      return { rev: parents[0]!, how: "the pull request's base branch" };
    }
    const baseRef = yield* githubBaseRef;
    if (!baseRef) return null;
    yield* gitIfSucceeds(repo, ["fetch", "--no-tags", "--deepen=50", "origin", baseRef]);
    const base = yield* mergeBase(repo, `origin/${baseRef}`);
    return base ? { rev: base, how: `merge base with origin/${baseRef}` } : null;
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
