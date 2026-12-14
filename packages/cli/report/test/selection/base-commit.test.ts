import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { explicitBase, pullRequestBase } from "@warmbuild/selection/git/base-commit";
import { inRepo } from "./repo.ts";

describe("base commit", () => {
  it.effect("compares with the merge base of an explicit ref", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.git("checkout", "-qb", "feature");
        r.write({ "app/App/Profile.swift": "struct Profile { let name: String; let age: Int }\n" });
        r.commit("feature");
        const base = yield* explicitBase(r.dir, "main");
        expect(base).toEqual({ rev: r.base, how: "merge base with main" });
      }),
    ),
  );

  it.effect("finds no base for a ref the repository cannot reach", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const base = yield* explicitBase(r.dir, "no-such-branch");
        expect(base).toBeNull();
      }),
    ),
  );

  it.effect("finds no pull request base without a merge commit or a base ref", () =>
    inRepo(
      (r) =>
        Effect.gen(function* () {
          const base = yield* pullRequestBase(r.dir);
          expect(base).toBeNull();
        }),
      { GITHUB_SHA: "HEAD" },
    ),
  );
});
