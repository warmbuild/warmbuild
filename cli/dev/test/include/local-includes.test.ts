import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { INCLUDE_LINE } from "../../src/include/line.ts";
import {
  localText,
  syncLinkedIncludes,
  syncLocalIncludes,
} from "../../src/include/local-includes.ts";
import { ensureProjectInclude } from "../../src/include/project-include.ts";
import { git, repo } from "./fixtures.ts";

describe("the project's include line", () => {
  it.effect(
    "writes the per-Mac file beside each including xcconfig, in every worktree, and git ignores it",
    () =>
      Effect.gen(function* () {
        const dir = repo({
          "ios/Base.xcconfig": `A = 1\n${INCLUDE_LINE}\n`,
          "Other.xcconfig": "B = 2\n",
        });
        git(
          dir,
          "worktree",
          "add",
          "-q",
          "-b",
          "feature",
          join(dir, "..", `${dir.split("/").at(-1)}-feature`),
        );
        const feature = join(dir, "..", `${dir.split("/").at(-1)}-feature`);
        const xcconfig = "/Users/you/.warmbuild/warmbuild.xcconfig";
        expect(yield* syncLocalIncludes(dir, xcconfig)).toEqual(["ios/Base.xcconfig"]);
        expect(readFileSync(join(dir, "ios/warmbuild.local.xcconfig"), "utf8")).toBe(
          localText(xcconfig),
        );
        expect(readFileSync(join(dir, "ios/warmbuild.local.xcconfig"), "utf8")).toContain(
          `#include? "${xcconfig}"`,
        );
        expect(existsSync(join(dir, "warmbuild.local.xcconfig"))).toBe(false);
        expect(git(dir, "status", "--porcelain")).toBe("");
        const scans = new Map<string, number>();
        yield* TestClock.setTime(1000);
        yield* syncLinkedIncludes([dir, feature], xcconfig, scans);
        expect(readFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "utf8")).toBe(
          localText(xcconfig),
        );
        expect(git(feature, "status", "--porcelain")).toBe("");
        writeFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "x");
        yield* TestClock.setTime(2000);
        yield* syncLinkedIncludes([dir, feature], xcconfig, scans);
        expect(readFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "utf8")).toBe("x");
        yield* TestClock.setTime(1000 + 5 * 60_000 + 1);
        yield* syncLinkedIncludes([dir, feature], xcconfig, scans);
        expect(readFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "utf8")).toBe(
          localText(xcconfig),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ensureProjectInclude: reports, adds when asked, and writes the per-Mac file", () =>
    Effect.gen(function* () {
      const dir = repo({ "project.yml": "name: App\n" });
      const xcconfig = "/Users/you/.warmbuild/warmbuild.xcconfig";
      const before = yield* ensureProjectInclude(dir, xcconfig, { add: false });
      expect(before).toMatchObject({
        todo: [{ kind: "xcodegen-create" }],
        changed: [],
        including: [],
      });
      const after = yield* ensureProjectInclude(dir, xcconfig, { add: true });
      expect(after).toMatchObject({
        todo: [],
        changed: ["Warmbuild.xcconfig", "project.yml"],
        including: ["Warmbuild.xcconfig"],
      });
      expect(readFileSync(join(dir, "warmbuild.local.xcconfig"), "utf8")).toBe(localText(xcconfig));
      expect((yield* ensureProjectInclude(dir, xcconfig, { add: true })).changed).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
