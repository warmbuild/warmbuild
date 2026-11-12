import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { applyPlans, cacheOverrides, ensureProjectInclude, harmfulOverrides, INCLUDE_LINE, includePlans, localText, packageDependencies, planDone, syncLinkedIncludes, syncLocalIncludes } from "../src/ProjectInclude.ts";

const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
const repo = (files: Record<string, string>) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wb-include-")));
  git(dir, "init", "-q");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
};

// A plain project whose Debug and Release are based on Config/Base.xcconfig (group path "Base.xcconfig").
const pbxproj = (based: boolean) => `// !$*UTF8*$!
{
	objects = {
		AAAAAAAAAAAAAAAAAAAAAAA1 /* Base.xcconfig */ = {isa = PBXFileReference; lastKnownFileType = text.xcconfig; path = Base.xcconfig; sourceTree = "<group>"; };
		AAAAAAAAAAAAAAAAAAAAAAA2 /* Project object */ = {
			isa = PBXProject;
			attributes = {
				LastUpgradeCheck = 2600;
			};
			buildConfigurationList = AAAAAAAAAAAAAAAAAAAAAAA3 /* Build configuration list for PBXProject "App" */;
		};
		AAAAAAAAAAAAAAAAAAAAAAA3 /* Build configuration list for PBXProject "App" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				AAAAAAAAAAAAAAAAAAAAAAA4 /* Debug */,
				AAAAAAAAAAAAAAAAAAAAAAA5 /* Release */,
			);
		};
		AAAAAAAAAAAAAAAAAAAAAAA4 /* Debug */ = {
			isa = XCBuildConfiguration;
			${based ? "baseConfigurationReference = AAAAAAAAAAAAAAAAAAAAAAA1 /* Base.xcconfig */;" : ""}
			name = Debug;
		};
		AAAAAAAAAAAAAAAAAAAAAAA5 /* Release */ = {
			isa = XCBuildConfiguration;
			${based ? "baseConfigurationReference = AAAAAAAAAAAAAAAAAAAAAAA1 /* Base.xcconfig */;" : ""}
			name = Release;
		};
	};
}
`;

describe("the project's include line", () => {
  it("names the Swift packages it cannot reach and the project settings that win over it", () => {
    // Billet's layout: an XcodeGen app with local packages and its own on-disk cache folder.
    const dir = repo({
      "apps/ios/project.yml": "name: Billet\nsettings:\n  configs:\n    Debug:\n      COMPILATION_CACHE_ENABLE_CACHING: $(BILLET_COMPILATION_CACHE:default=YES)\n      COMPILATION_CACHE_CAS_PATH: $(HOME)/Library/Caches/billet\npackages:\n  BilletCore:\n    path: ../../packages/ios/core\n  Remote:\n    url: https://github.com/acme/remote\n",
      "packages/ios/core/Package.swift": '// swift-tools-version: 6.0\nimport PackageDescription\nlet package = Package(\n  name: "BilletCore",\n  products: [.library(name: "Persistence", targets: ["Persistence"])]\n)\n',
      "Plain/App.xcodeproj/project.pbxproj": `{\n\t\tBBBBBBBBBBBBBBBBBBBBBBB1 = {\n\t\t\tisa = XCRemoteSwiftPackageReference;\n\t\t\trepositoryURL = "https://github.com/acme/thing.git";\n\t\t};\n\t\tBBBBBBBBBBBBBBBBBBBBBBB2 = {\n\t\t\tisa = XCLocalSwiftPackageReference;\n\t\t\trelativePath = ../Local;\n\t\t};\n\t\t\t\tSWIFT_OTHER_PREFIX_MAPPINGS = "/a=/b";\n}\n`,
    });
    expect(packageDependencies(dir)).toEqual(["BilletCore", "Local", "Remote", "thing"]);
    const overrides = cacheOverrides(dir);
    expect(overrides).toEqual([
      { file: "Plain/App.xcodeproj/project.pbxproj", names: ["SWIFT_OTHER_PREFIX_MAPPINGS"] },
      { file: "apps/ios/project.yml", names: ["COMPILATION_CACHE_CAS_PATH", "COMPILATION_CACHE_ENABLE_CACHING"] },
    ]);
    // Another on-disk folder still caches through the server; other prefix maps do not.
    expect(harmfulOverrides(overrides)).toEqual([{ file: "Plain/App.xcodeproj/project.pbxproj", names: ["SWIFT_OTHER_PREFIX_MAPPINGS"] }]);
    const state = ensureProjectInclude(dir, "/Users/me/.warmbuild/warmbuild.xcconfig", { add: true });
    expect(state.packages).toContain("BilletCore");
    expect(packageDependencies(repo({ "project.yml": "name: App\n" }))).toEqual([]);
  });

  it("XcodeGen with configFiles: adds the line to each base xcconfig, once", () => {
    const dir = repo({ "ios/project.yml": "name: App\nconfigFiles:\n  Debug: Config/Debug.xcconfig\n  Release: Config/Release.xcconfig\n", "ios/Config/Debug.xcconfig": "SWIFT_VERSION = 6", "ios/Config/Release.xcconfig": "SWIFT_VERSION = 6\n" });
    const plans = includePlans(dir);
    expect(plans).toEqual([{ kind: "xcconfigs", project: "ios/project.yml", files: ["ios/Config/Debug.xcconfig", "ios/Config/Release.xcconfig"], missing: ["ios/Config/Debug.xcconfig", "ios/Config/Release.xcconfig"] }]);
    expect(applyPlans(dir, plans)).toEqual(["ios/Config/Debug.xcconfig", "ios/Config/Release.xcconfig"]);
    const debug = readFileSync(join(dir, "ios/Config/Debug.xcconfig"), "utf8");
    expect(debug.startsWith("SWIFT_VERSION = 6\n")).toBe(true);
    expect(debug.trimEnd().endsWith(INCLUDE_LINE)).toBe(true);
    expect(includePlans(dir).every(planDone)).toBe(true);
  });

  it("XcodeGen without configFiles: creates Warmbuild.xcconfig and names it for every configuration, keeping project.yml's text", () => {
    const yml = "# the app\nname: App\nconfigs:\n  Debug: debug\n  Beta: release\n  Release: release\ntargets: {}\n";
    const dir = repo({ "project.yml": yml });
    const plans = includePlans(dir);
    expect(plans).toEqual([{ kind: "xcodegen-create", project: "project.yml", file: "Warmbuild.xcconfig", configs: ["Debug", "Beta", "Release"] }]);
    applyPlans(dir, plans);
    const after = readFileSync(join(dir, "project.yml"), "utf8");
    expect(after.startsWith(yml)).toBe(true);
    expect(parse(after).configFiles).toEqual({ Debug: "Warmbuild.xcconfig", Beta: "Warmbuild.xcconfig", Release: "Warmbuild.xcconfig" });
    expect(readFileSync(join(dir, "Warmbuild.xcconfig"), "utf8")).toContain(INCLUDE_LINE);
    // Not committed yet, and already counts as done.
    expect(includePlans(dir).every(planDone)).toBe(true);
  });

  it("a plain .xcodeproj: its base xcconfig, or by hand when there is none", () => {
    const based = repo({ "App.xcodeproj/project.pbxproj": pbxproj(true), "Config/Base.xcconfig": "// base\n" });
    expect(includePlans(based)).toEqual([{ kind: "xcconfigs", project: "App.xcodeproj/project.pbxproj", files: ["Config/Base.xcconfig"], missing: ["Config/Base.xcconfig"] }]);
    const plain = repo({ "App.xcodeproj/project.pbxproj": pbxproj(false) });
    expect(includePlans(plain)).toMatchObject([{ kind: "manual", project: "App.xcodeproj/project.pbxproj" }]);
    // A project XcodeGen generates is handled through its project.yml.
    const generated = repo({ "App.xcodeproj/project.pbxproj": pbxproj(false), "project.yml": "name: App\n" });
    expect(includePlans(generated).map((p) => p.kind)).toEqual(["xcodegen-create"]);
  });

  it("writes the per-Mac file beside each including xcconfig, in every worktree, and git ignores it", () => {
    const dir = repo({ "ios/Base.xcconfig": `A = 1\n${INCLUDE_LINE}\n`, "Other.xcconfig": "B = 2\n" });
    git(dir, "worktree", "add", "-q", "-b", "feature", join(dir, "..", `${dir.split("/").at(-1)}-feature`));
    const feature = join(dir, "..", `${dir.split("/").at(-1)}-feature`);
    const xcconfig = "/Users/you/.warmbuild/warmbuild.xcconfig";
    expect(syncLocalIncludes(dir, xcconfig)).toEqual(["ios/Base.xcconfig"]);
    expect(readFileSync(join(dir, "ios/warmbuild.local.xcconfig"), "utf8")).toBe(localText(xcconfig));
    expect(readFileSync(join(dir, "ios/warmbuild.local.xcconfig"), "utf8")).toContain(`#include? "${xcconfig}"`);
    expect(existsSync(join(dir, "warmbuild.local.xcconfig"))).toBe(false);
    expect(git(dir, "status", "--porcelain")).toBe("");
    const scans = new Map<string, number>();
    syncLinkedIncludes([dir, feature], xcconfig, scans, 1000);
    expect(readFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "utf8")).toBe(localText(xcconfig));
    expect(git(feature, "status", "--porcelain")).toBe("");
    // Not again within the interval.
    writeFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "x");
    syncLinkedIncludes([dir, feature], xcconfig, scans, 2000);
    expect(readFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "utf8")).toBe("x");
    syncLinkedIncludes([dir, feature], xcconfig, scans, 1000 + 5 * 60_000 + 1);
    expect(readFileSync(join(feature, "ios/warmbuild.local.xcconfig"), "utf8")).toBe(localText(xcconfig));
  });

  it("ensureProjectInclude: reports, adds when asked, and writes the per-Mac file", () => {
    const dir = repo({ "project.yml": "name: App\n" });
    const xcconfig = "/Users/you/.warmbuild/warmbuild.xcconfig";
    const before = ensureProjectInclude(dir, xcconfig, { add: false });
    expect(before).toMatchObject({ todo: [{ kind: "xcodegen-create" }], changed: [], including: [] });
    const after = ensureProjectInclude(dir, xcconfig, { add: true });
    expect(after).toMatchObject({ todo: [], changed: ["Warmbuild.xcconfig", "project.yml"], including: ["Warmbuild.xcconfig"] });
    expect(readFileSync(join(dir, "warmbuild.local.xcconfig"), "utf8")).toBe(localText(xcconfig));
    expect(ensureProjectInclude(dir, xcconfig, { add: true }).changed).toEqual([]);
  });
});
