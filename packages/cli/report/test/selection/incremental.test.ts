import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { SecretStore } from "@warmbuild/auth/credentials";
import { worktree } from "@warmbuild/selection/git/git";
import { chooseSelection } from "@warmbuild/selection/incremental/incremental";
import { ownDelta } from "@warmbuild/selection/incremental/own-delta";
import { pullRequestNumber } from "@warmbuild/selection/incremental/pull-request";
import type { TestsFlags } from "@warmbuild/selection/tests-flags";
import { inRepo, type Repo } from "./repo.ts";

const flags = (baseline: string | null): TestsFlags => ({
  changed: false,
  depth: 2,
  maxFiles: 40,
  ignore: [],
  target: [],
  sample: 0,
  out: Option.none(),
  summary: Option.none(),
  repo: ".",
  base: Option.none(),
  format: "json",
  always: [],
  hints: false,
  incremental: true,
  baseline: baseline === null ? Option.none() : Option.some(baseline),
  url: Option.none(),
  slow: false,
  flaky: false,
  failing: false,
  json: true,
  limit: 20,
  scheme: Option.none(),
});

const PRICE = "struct Price { let cents: Int; var euros: Int { cents / 100 } }\n";
const PROFILE = "struct Profile { let name: String; var shout: String { name } }\n";

const onBranch = (r: Repo, branch: string, files: Record<string, string>) => {
  r.git("checkout", "-q", branch);
  r.write(files);
  return r.commit(`${branch} change`);
};

// What GitHub builds for a pull request: a commit on the base branch's tip merging the head.
const mergeCommit = (r: Repo, mainTip: string) => {
  r.git("checkout", "-q", "--detach", mainTip);
  r.git("-c", "user.name=t", "-c", "user.email=t@t", "merge", "--no-ff", "-q", "-m", "m", "pr");
  return r.git("rev-parse", "HEAD").trim();
};

const startPullRequest = (r: Repo, files: Record<string, string>) => {
  r.git("checkout", "-q", "-b", "pr");
  r.write(files);
  r.commit("pr first");
  return mergeCommit(r, r.base);
};

const selectAt = (r: Repo, mainTip: string, baseline: string | null) =>
  Effect.gen(function* () {
    const head = yield* worktree(r.dir);
    const base = { rev: mainTip, how: "the pull request's base branch" };
    const chosen = chooseSelection(r.dir, base, head, [], flags(baseline));
    return yield* chosen.pipe(Effect.provide(SecretStore.file));
  });

describe("incremental selection", () => {
  it.effect("selects only what changed since the baseline push, within the merge-base set", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const baseline = startPullRequest(r, { "app/App/Price.swift": PRICE });
        onBranch(r, "pr", { "app/App/Profile.swift": PROFILE });
        mergeCommit(r, r.base);
        const chosen = yield* selectAt(r, r.base, baseline);
        expect(chosen.note?.rev).toBe(baseline);
        expect(chosen.base?.rev).toBe(baseline);
        expect(chosen.selection.ids).toEqual(["AppTests/profileName()", "AppUITests/FlowTests"]);
        expect(chosen.selection.changed).toBe(1);
      }),
    ),
  );

  it.effect("leaves out what only the main branch changed between the pushes", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const baseline = startPullRequest(r, { "app/App/Price.swift": PRICE });
        const mainTip = onBranch(r, "main", { "app/App/Cart.swift": "struct Cart {}\n" });
        onBranch(r, "pr", { "README.md": "# pull request\n" });
        mergeCommit(r, mainTip);
        const chosen = yield* selectAt(r, mainTip, baseline);
        expect(chosen.note?.rev).toBe(baseline);
        expect(chosen.selection.selectedTests).toBe(0);
        expect(chosen.selection.reason).toBe("no project or test file changed");
      }),
    ),
  );

  it.effect("compares with the merge base when this is not a pull request job", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        startPullRequest(r, { "app/App/Price.swift": PRICE });
        const chosen = yield* selectAt(r, r.base, null);
        expect(chosen.note).toEqual({
          rev: null,
          text: "merge base: this job is not a pull request",
        });
        expect(chosen.base?.rev).toBe(r.base);
        expect(chosen.selection.ids).toContain("AppTests/PriceTests");
      }),
    ),
  );

  it.effect("compares with the merge base when the only passing push is this one", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const head = startPullRequest(r, { "app/App/Price.swift": PRICE });
        const chosen = yield* selectAt(r, r.base, head);
        expect(chosen.note?.text).toBe(
          "merge base: no earlier push of this pull request has passed its tests",
        );
      }),
    ),
  );

  it.effect("compares with the merge base when the baseline is unknown here", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        startPullRequest(r, { "app/App/Price.swift": PRICE });
        const chosen = yield* selectAt(r, r.base, "0123456789012345678901234567890123456789");
        expect(chosen.note?.text).toMatch(/^merge base: the baseline 0123456789 is unknown here/);
      }),
    ),
  );

  it.effect("compares with the merge base when the pull request was rewritten", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const baseline = startPullRequest(r, { "app/App/Price.swift": PRICE });
        r.git("checkout", "-q", "-B", "pr", r.base);
        r.write({ "app/App/Price.swift": `${PRICE}// rewritten\n` });
        r.commit("pr rewritten");
        mergeCommit(r, r.base);
        const chosen = yield* selectAt(r, r.base, baseline);
        expect(chosen.note?.text).toMatch(/^merge base: the baseline \w+ is not an ancestor/);
      }),
    ),
  );

  it.effect("compares with the merge base when the changes since would run everything", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const baseline = startPullRequest(r, { "app/App/Price.swift": PRICE });
        onBranch(r, "pr", { "app/App/Assets.xcassets/Contents.json": '{"info":{}}\n' });
        mergeCommit(r, r.base);
        const chosen = yield* selectAt(r, r.base, baseline);
        expect(chosen.note?.text).toMatch(/^merge base: the delta runs everything: /);
        expect(chosen.selection.all).toBe(true);
      }),
    ),
  );

  it.effect("never selects more than the merge base does", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const baseline = startPullRequest(r, { "app/App/Price.swift": PRICE });
        onBranch(r, "pr", { "app/App/Price.swift": "struct Price { let cents: Int }\n" });
        mergeCommit(r, r.base);
        const chosen = yield* selectAt(r, r.base, baseline);
        expect(chosen.note?.text).toBe("merge base: the delta selects more");
        expect(chosen.selection.selectedTests).toBe(0);
      }),
    ),
  );
});

describe("the pull request's own delta", () => {
  it("keeps the files the pull request changed that differ between the pushes", () => {
    const delta = ownDelta({
      now: ["a.swift", "b.swift"],
      earlier: ["b.swift", "c.swift"],
      differing: ["b.swift", "c.swift", "d.swift", "a.swift"],
    });
    expect(delta).toEqual(["a.swift", "b.swift", "c.swift"]);
  });

  it("is empty when the pushes hold the same content", () => {
    expect(ownDelta({ now: ["a.swift"], earlier: ["a.swift"], differing: ["d.swift"] })).toEqual(
      [],
    );
  });

  it("reads the pull request number from a merge ref", () => {
    expect(pullRequestNumber("refs/pull/245/merge")).toBe(245);
    expect(pullRequestNumber("refs/heads/main")).toBeNull();
    expect(pullRequestNumber(undefined)).toBeNull();
  });
});
