import { describe, expect, it } from "@effect/vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { changedPaths, commitTree, repoRoot, resolveBase } from "@warmbuild/selection/git";
import { inRepo, services } from "./selection-repo.ts";

describe("selection", () => {
  it.effect("compares a pull request's merge commit with its first parent", () =>
    inRepo(
      (r) =>
        Effect.gen(function* () {
          r.git("checkout", "-qb", "feature");
          r.write({
            "app/App/Profile.swift": "struct Profile { let name: String; let age: Int }\n",
          });
          r.commit("feature");
          r.git("checkout", "-q", "main");
          r.write({
            "app/App/Cart.swift": 'struct Cart { var items: [Price] = []; var note = "" }\n',
          });
          const mainTip = r.commit("main moves");
          r.git(
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "merge",
            "-q",
            "--no-ff",
            "feature",
            "-m",
            "merge",
          );
          const base = yield* resolveBase(r.dir, null);
          expect(base?.rev).toBe(mainTip);
          expect(yield* changedPaths(r.dir, base!.rev, false)).toEqual(["app/App/Profile.swift"]);
        }),
      { GITHUB_EVENT_NAME: "pull_request" },
    ),
  );

  it.effect("reads a commit's files byte for byte, whatever their encoding", () =>
    inRepo((r) =>
      Effect.gen(function* () {
        r.write({
          "app/App/Price.swift": "// Prix en €, ünïcødé\nstruct Price { let cents: Int }\n",
        });
        const tip = r.commit("unicode");
        const tree = yield* commitTree(r.dir, tip);
        expect(tree.swift.get("app/App/Price.swift")?.declares).toEqual(["Price"]);
        expect(tree.swift.get("app/App/Cart.swift")?.declares).toEqual(["Cart"]);
      }),
    ),
  );

  it.effect("names git's complaint when the directory is no repository", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "wb-norepo-"));
      const error = yield* Effect.flip(repoRoot(dir));
      expect(error._tag).toBe("GitError");
      expect(error.message).toMatch(/^git rev-parse --show-toplevel: fatal: not a git repository/);
    }).pipe(Effect.provide(services())),
  );
});
