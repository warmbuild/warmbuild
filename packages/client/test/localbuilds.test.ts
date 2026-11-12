import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseXcodebuild, worktreeOfBuild } from "../src/LocalBuilds.ts";
import { projectsOf, upFrom, worktreeOf } from "../src/Worktrees.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-builds-")));
describe("running builds", () => {
  it("reads the project and DerivedData of an xcodebuild from ps", () => {
    expect(parseXcodebuild("  4242 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild build -project apps/ios/App.xcodeproj -scheme App -derivedDataPath dd")).toEqual({
      pid: 4242,
      project: "apps/ios/App.xcodeproj",
      derivedData: "dd",
    });
    expect(parseXcodebuild("17 xcodebuild -workspace App.xcworkspace -scheme App")).toMatchObject({ project: "App.xcworkspace" });
    expect(parseXcodebuild("18 /usr/bin/node xcodebuild.js")).toBeUndefined();
    expect(parseXcodebuild("19 /bin/zsh -c xcodebuild build")).toBeUndefined();
  });

  it("finds the linked worktree a build runs in, the deepest when nested", () => {
    const worktrees = ["/Users/a/app", "/Users/a/app/.worktrees/x", "/Users/a/app-2"];
    expect(worktreeOfBuild({ cwd: "/Users/a/app-2", project: "ios/App.xcodeproj" }, worktrees)).toBe("/Users/a/app-2");
    expect(worktreeOfBuild({ cwd: "/", project: "/Users/a/app/.worktrees/x/ios/App.xcodeproj" }, worktrees)).toBe("/Users/a/app/.worktrees/x");
    expect(worktreeOfBuild({ cwd: "/Users/a/app/ios", project: undefined }, worktrees)).toBe("/Users/a/app");
    expect(worktreeOfBuild({ cwd: "/Users/a/other", project: undefined }, worktrees)).toBeUndefined();
    expect(worktreeOf("/Users/a/app-2x", worktrees)).toBeUndefined();
  });
});

describe("projects", () => {
  it("counts the levels from SRCROOT up to the checkout", () => {
    expect(upFrom("")).toBe("");
    expect(upFrom("apps/ios")).toBe("/../..");
  });

  it("finds generated projects git ignores, outside dependency folders", () => {
    const dir = temp();
    mkdirSync(join(dir, "apps", "ios", "Billet.xcodeproj"), { recursive: true });
    writeFileSync(join(dir, "apps", "ios", "Billet.xcodeproj", "project.pbxproj"), "");
    mkdirSync(join(dir, "node_modules", "x", "X.xcodeproj"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "x", "X.xcodeproj", "project.pbxproj"), "");
    expect(projectsOf(dir)).toEqual(new Map([["Billet", "apps/ios"]]));
  });
});
