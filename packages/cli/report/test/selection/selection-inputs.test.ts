import { describe, expect, it } from "@effect/vitest";
import { join } from "node:path";
import { Effect, Option } from "effect";
import { SecretStore } from "@warmbuild/auth/credentials";
import { worktree } from "@warmbuild/selection/git/git";
import { alwaysRun, SelectionError, selectAgainst } from "@warmbuild/selection/selection-inputs";
import type { SelectFlags, TestsFlags } from "@warmbuild/selection/tests-flags";
import { inRepo, run } from "./repo.ts";

const selectFlags: SelectFlags = {
  changed: true,
  depth: 2,
  maxFiles: 40,
  ignore: [],
  target: [],
  sample: 0,
};

const testsFlags = (always: ReadonlyArray<string>): TestsFlags => ({
  ...selectFlags,
  repo: ".",
  base: Option.none(),
  format: "json",
  always,
  hints: false,
  incremental: false,
  baseline: Option.none(),
  url: Option.none(),
  slow: false,
  flaky: false,
  failing: false,
  json: false,
  limit: 10,
  scheme: Option.none(),
  out: Option.none(),
  summary: Option.none(),
});

const base = (rev: string) => ({ rev, how: "test" });

const NO_CREDENTIALS = { WARMBUILD_CREDENTIALS: "/nonexistent/warmbuild/credentials.json" };

describe("selection inputs", () => {
  it.effect("selects against a base like select does on the same trees", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({ "app/App/Price.swift": "struct Price { let cents: Int; let tax: Int }\n" });
        const head = yield* worktree(r.dir);
        const selection = yield* selectAgainst(r.dir, base(r.base), head, [], selectFlags);
        const expected = yield* run(r, r.base);
        expect(selection.ids).toEqual(expected.ids);
        expect(selection.ids).toContain("AppTests/PriceTests");
      }),
    ),
  );

  it.effect("rejects an --ignore pattern that is no regular expression", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        const head = yield* worktree(r.dir);
        const flags = { ...selectFlags, ignore: ["("] };
        const error = yield* Effect.flip(selectAgainst(r.dir, base(r.base), head, [], flags));
        expect(error).toBeInstanceOf(SelectionError);
        expect(error.message).toMatch(/^--ignore \(: /);
      }),
    ),
  );

  it.effect("reads --always entries inline and from @files", () =>
    inRepo(
      (r) =>
        Effect.gen(function* () {
          r.write({ "always.txt": "AppTests/CartTests\n\n  AppTests/PriceTests  \n" });
          const listFile = join(r.dir, "always.txt");
          const flags = testsFlags(["AppTests/FlowTests", `@${listFile}`]);
          const always = yield* alwaysRun(r.dir, flags).pipe(Effect.provide(SecretStore.file));
          expect(always).toEqual([
            "AppTests/FlowTests",
            "AppTests/CartTests",
            "AppTests/PriceTests",
          ]);
        }),
      NO_CREDENTIALS,
    ),
  );

  it.effect("names the --always file it cannot read", () =>
    inRepo(
      (r) =>
        Effect.gen(function* () {
          const missing = join(r.dir, "missing.txt");
          const always = alwaysRun(r.dir, testsFlags([`@${missing}`]));
          const error = yield* Effect.flip(always.pipe(Effect.provide(SecretStore.file)));
          expect(error).toBeInstanceOf(SelectionError);
          expect(error.message).toContain(`--always @${missing}: `);
        }),
      NO_CREDENTIALS,
    ),
  );
});
