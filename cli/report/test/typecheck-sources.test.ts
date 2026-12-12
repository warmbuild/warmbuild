import { describe, expect, it } from "@effect/vitest";
import { bodyRange, nthDeclaration } from "@warmbuild/typecheck/declaration-lines";
import { changedRanges } from "@warmbuild/typecheck/changed-swift";
import { targetIndex } from "@warmbuild/typecheck/targets";
import { SCREEN_HEAD } from "./typecheck-fixtures.ts";

const LIST_SCREEN_BODY_BRACE_LINE = 19;

const SYNCHRONIZED_PROJECT = `// !$*UTF8*$!
{ objects = {
		AAAAAAAAAAAAAAAAAAAAAAA1 /* App */ = {
			isa = PBXFileSystemSynchronizedRootGroup;
			path = App;
			sourceTree = "<group>";
		};
		AAAAAAAAAAAAAAAAAAAAAAA2 /* Old.swift in Sources */ = {isa = PBXBuildFile; fileRef = AAAAAAAAAAAAAAAAAAAAAAA3 /* Old.swift */; };
		AAAAAAAAAAAAAAAAAAAAAAA3 /* Old.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = Old.swift; sourceTree = "<group>"; };
		AAAAAAAAAAAAAAAAAAAAAAA4 /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			files = (
				AAAAAAAAAAAAAAAAAAAAAAA2 /* Old.swift in Sources */,
			);
		};
		AAAAAAAAAAAAAAAAAAAAAAA5 /* My App */ = {
			isa = PBXNativeTarget;
			buildPhases = (
				AAAAAAAAAAAAAAAAAAAAAAA4 /* Sources */,
			);
			fileSystemSynchronizedGroups = (
				AAAAAAAAAAAAAAAAAAAAAAA1 /* App */,
			);
			name = "My App";
		};
	};
}`;

describe("type-check plan", () => {
  it("knows the targets of synchronized folders and of Sources phases in an .xcodeproj", () => {
    const files: Record<string, string> = {
      "ios/My.xcodeproj/project.pbxproj": SYNCHRONIZED_PROJECT,
    };
    const index = targetIndex(Object.keys(files), (p) => files[p] ?? null);
    expect(index.targetsOf("ios/App/Views/Home.swift")).toEqual(["My App"]);
    expect(index.targetsOf("ios/Legacy/Old.swift")).toEqual(["My App"]);
    expect(index.targetsOf("ios/Other/New.swift")).toEqual([]);
  });

  it("reads the changed lines of a diff", () => {
    const diff = [
      "diff --git a/a.swift b/a.swift",
      "--- a/a.swift",
      "+++ b/a.swift",
      "@@ -3 +3,2 @@",
      "-x",
      "+y",
      "+z",
      "@@ -10,2 +11,0 @@",
      "diff --git a/n.swift b/n.swift",
      "--- /dev/null",
      "+++ b/n.swift",
      "@@ -0,0 +1,4 @@",
    ].join("\n");
    expect(Object.fromEntries(changedRanges(diff))).toEqual({
      "a.swift": { ranges: [[3, 4]], added: false },
      "n.swift": { ranges: [[1, 4]], added: true },
    });
  });

  it("finds a declaration's body and which of the same name it is", () => {
    expect(bodyRange(SCREEN_HEAD, LIST_SCREEN_BODY_BRACE_LINE, 23)).toEqual([19, 24]);
    expect(bodyRange(SCREEN_HEAD, 12, 7)).toEqual([12, 12]);
    expect(
      nthDeclaration(SCREEN_HEAD, "getter for property 'body'", LIST_SCREEN_BODY_BRACE_LINE),
    ).toBe(1);
    expect(nthDeclaration(SCREEN_HEAD, "getter for property 'body'", 4)).toBe(0);
  });
});

describe("declaration bodies", () => {
  it("ends at the closing brace, at the declaration's line without a body, at the end unclosed", () => {
    const source =
      "struct A {\n  func f() {\n    if x { y() }\n  }\n  var v: Int\n\n  func g() {\n";
    expect(bodyRange(source, 2, 3)).toEqual([2, 4]);
    expect(bodyRange(source, 5, 3)).toEqual([5, 5]);
    expect(bodyRange(source, 7, 3)).toEqual([7, 7]);
    expect(bodyRange('func h() { let s = "}" // }\n}\n', 1, 1)).toEqual([1, 2]);
  });
});
