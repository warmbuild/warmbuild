import { describe, expect, it } from "@effect/vitest";
import type { CiReport } from "@warmbuild/api/CiReport";
import { findings } from "@warmbuild/api/Findings";
import { typecheckDiff, typecheckView } from "@warmbuild/api/Typecheck";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { slf } from "./slf.ts";
import { activityLogFromXcresult, summarizeBuild } from "../src/build-summary.ts";
import { markdown } from "../src/report-summary.ts";
import { inReport, parsedLog } from "./report-harness.ts";
import { finishTypecheck } from "@warmbuild/typecheck/collect";
import { typecheckNotes } from "@warmbuild/xcode/typecheck-notes";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { changedRanges } from "@warmbuild/typecheck/changed-swift";
import { bodyRange, nthDeclaration } from "@warmbuild/typecheck/declaration-lines";
import {
  c99,
  type PlanOptions,
  TypecheckPlan,
  planTypecheck,
  xcconfigLines,
} from "@warmbuild/typecheck/plan";
import { typecheckAnnotations, typecheckMarkdown } from "@warmbuild/typecheck/summary";
import { targetIndex } from "@warmbuild/typecheck/targets";

// What xcodebuild printed for billet's FeatureUs on a GitHub runner (paths shortened), and the
// warnings swiftc 6.4 prints with -warn-long-function-bodies / -warn-long-expression-type-checking.
const GAVE_UP =
  "/Users/runner/work/app/app/packages/ios/features/Sources/FeatureUs/ListScreen.swift:104:15: error: the compiler is unable to type-check this expression in reasonable time; try breaking up the expression into distinct sub-expressions";
const TIMED = [
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:20:20: warning: getter for property 'body' took 1520ms to type-check (limit: 100ms)",
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:24:9: warning: expression took 812ms to type-check (limit: 100ms)",
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:4:20: warning: getter for property 'body' took 240ms to type-check (limit: 100ms)",
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListRow.swift:3:8: warning: instance method 'render(a:)' took 130ms to type-check (limit: 100ms)",
];

describe("type-check notes", () => {
  it("reads times and failures from compiler output, any line ending", () => {
    const notes = typecheckNotes(["Cache miss", GAVE_UP, ...TIMED, "            ^~~~~"].join("\r"));
    expect(notes.map((n) => [n.kind, n.line, n.ms, n.name])).toEqual([
      ["error", 104, 0, ""],
      ["function", 20, 1520, "getter for property 'body'"],
      ["expression", 24, 812, ""],
      ["function", 4, 240, "getter for property 'body'"],
      ["function", 3, 130, "instance method 'render(a:)'"],
    ]);
    expect(typecheckNotes("SwiftCompile normal arm64 X.swift\rCache hit")).toEqual([]);
  });

  it("finds them in Xcode's build log, once per place, with the target", () => {
    const log = parsedLog(
      slf([
        { signature: "SwiftCompile normal arm64 Compiling\\ ListRow.swift,\\ ListScreen.swift /x/ListRow.swift (in target 'FeatureUs' from project 'Features')", text: ["Cache miss", ...TIMED, GAVE_UP].join("\r") },
        { signature: "SwiftCompile normal arm64 /x/ListScreen.swift (in target 'FeatureUs' from project 'Features')", text: GAVE_UP },
      ]),
    );
    const b = summarizeBuild(log);
    expect(b.typecheck?.[0]).toMatchObject({ kind: "error", line: 104, target: "FeatureUs" });
    expect(b.typecheck?.filter((e) => e.kind === "error")).toHaveLength(1);
    expect(b.typecheck?.[1]).toMatchObject({ kind: "function", ms: 1520, target: "FeatureUs" });
  });

  it("finds them in a result bundle's build log", () => {
    const b = summarizeBuild(
      activityLogFromXcresult({
        title: "Build",
        startTime: 800_000_000,
        duration: 10,
        subsections: [{ title: "Compile ListScreen.swift (in target 'FeatureUs' from project 'Features')", startTime: 800_000_001, duration: 3, commandInvocationDetails: { commandDetails: "SwiftCompile normal arm64 (in target 'FeatureUs' from project 'Features')", emittedOutput: `Cache miss\n${GAVE_UP}\n` } }],
      }),
    );
    expect(b.typecheck).toEqual([expect.objectContaining({ kind: "error", line: 104, target: "FeatureUs" })]);
  });
});

// A batch job prints the diagnostics it replays or emits first and its cache result after them
// (billet's app target: every batch has warnings, so none of their results were counted).
describe("cache results after diagnostics", () => {
  const WARNING = "/x/CatRoom.swift:274:64: warning: 'unowned' ownership of capture 'self' differs\r    cameraDirection: { [unowned self] in cameraDirection })\r                       ^";
  it("counts them in Xcode's build log", () => {
    const b = summarizeBuild(
      parsedLog(
        slf([
          { signature: "SwiftCompile normal arm64 Compiling\\ AppHeader.swift,\\ CatRoom.swift (in target 'Billet' from project 'Billet')", text: `${WARNING}\rCache miss` },
          { signature: "SwiftCompile normal arm64 Compiling\\ HomeView.swift (in target 'Billet' from project 'Billet')", text: `${WARNING}\rCache hit\r` },
          { signature: "SwiftEmitModule normal arm64 Emitting\\ module\\ for\\ Billet (in target 'Billet' from project 'Billet')", text: "Cache miss" },
          { signature: "SwiftCompile normal arm64 /x/Other.swift (in target 'Billet' from project 'Billet')", text: "/x/Other.swift:1:1: warning: Cache miss is not a line of its own" },
        ]),
      ),
    );
    expect(b.targets.find((t) => t.name === "Billet")).toMatchObject({ cacheHits: 1, cacheMisses: 2 });
    expect([b.cacheHits, b.cacheMisses]).toEqual([1, 2]);
  });

  it("counts them in a result bundle's build log", () => {
    const b = summarizeBuild(
      activityLogFromXcresult({
        title: "Build",
        startTime: 800_000_000,
        duration: 10,
        subsections: [{ title: "Compile AppHeader.swift (in target 'Billet' from project 'Billet')", startTime: 800_000_001, duration: 3, commandInvocationDetails: { commandDetails: "SwiftCompile normal arm64 (in target 'Billet' from project 'Billet')", emittedOutput: `${WARNING.replace(/\r/g, "\n")}\nCache hit\n` } }],
      }),
    );
    expect([b.cacheHits, b.cacheMisses]).toEqual([1, 0]);
    expect(b.categories.cache?.taskMs).toBeGreaterThan(0);
  });
});

const SCREEN_BASE = `import SwiftUI

struct Header: View {
  var body: some View {
    Text("Groceries")
  }
}

struct ListScreen: View {
  @State var items: [Int] = []
  var body: some View {
    VStack {
      Header()
    }
  }
}
`;
const SCREEN_HEAD = `import SwiftUI

struct Header: View {
  var body: some View {
    Text("Groceries")
  }
}

struct ListScreen: View {
  @State var items: [Int] = []
  @State var scroll = 0
  var total: Double { 1 }

  func top() {}

  var other: Int { 2 }

  // The new body.
  var body: some View {
    VStack {
      Header()
      Button("Top") { withAnimation(.spring(duration: 0.25)) { scroll = items.count * 2 + 1 - items.count / 3 } }
    }
  }
}
`;

const git = (repo: string, ...args: Array<string>) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const write = (repo: string, files: Record<string, string>) => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), text);
  }
};

// A repository checked out the way actions/checkout does for a pull request: HEAD is GitHub's merge
// commit, its first parent the base branch.
const pullRequestRepo = (base: Record<string, string>, head: Record<string, string>) => {
  const repo = mkdtempSync(join(tmpdir(), "wb-typecheck-"));
  git(repo, "init", "-q", "-b", "main");
  write(repo, base);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "checkout", "-q", "-b", "feature");
  write(repo, head);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "change");
  git(repo, "checkout", "-q", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "main moves on");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "feature");
  return repo;
};

const PACKAGE = `// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "Features", targets: [
  .target(name: "FeatureUs"),
  .target(name: "Legacy", path: "Old/LegacyCode"),
])
`;

// The plan as the Action's main step makes it, in a job for this GitHub event.
const planIn = (event: string, options: PlanOptions) =>
  planTypecheck(options).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ConfigProvider.layer(ConfigProvider.fromEnvRecord({ GITHUB_EVENT_NAME: event })),
      ),
    ),
  );

describe("type-check plan", () => {
  it.effect("times only the targets a pull request's Swift changes are in, and only in pull requests", () =>
    Effect.gen(function* () {
    const repo = pullRequestRepo(
      {
        "packages/features/Package.swift": PACKAGE,
        "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_BASE,
        "packages/features/Sources/Other/Other.swift": "let x = 1\n",
        "packages/features/Old/LegacyCode/L.swift": "let l = 1\n",
        "apps/ios/project.yml": "targets:\n  App:\n    type: application\n    sources: [App]\n",
        "apps/ios/App/AppMain.swift": "let a = 1\n",
      },
      {
        "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_HEAD,
        "packages/features/Sources/FeatureUs/ListRow.swift": "struct ListRow {}\n",
        "packages/features/Old/LegacyCode/L.swift": "let l = 2\n",
        "apps/ios/App/AppMain.swift": "let a = 2\n",
        "README.md": "docs\n",
      },
    );
    const plan = yield* planIn("pull_request", { repo, now: 1 });
    expect(plan.off).toBeNull();
    expect(plan.targets).toEqual(["App", "FeatureUs", "Legacy"]);
    expect(plan.files["packages/features/Sources/FeatureUs/ListRow.swift"]).toEqual({ ranges: [[1, 1]], added: true });
    expect(plan.files["packages/features/Sources/FeatureUs/ListScreen.swift"]!.added).toBe(false);
    expect((yield* planIn("push", { repo })).off).toMatch(/not a pull request/);
    // FeatureUs holds no unchanged file; the app and Legacy none either, Other is not changed.
    const capped = yield* planIn("pull_request", { repo, maxFiles: 0 });
    expect(capped.targets).toEqual(["App", "FeatureUs", "Legacy"]);
    const bigger = pullRequestRepo(
      { "packages/features/Package.swift": PACKAGE, "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_BASE, "packages/features/Sources/FeatureUs/Unchanged.swift": "let u = 1\n", "packages/features/Old/LegacyCode/L.swift": "let l = 1\n" },
      { "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_HEAD, "packages/features/Old/LegacyCode/L.swift": "let l = 2\n" },
    );
    const skipped = yield* planIn("pull_request", { repo: bigger, maxFiles: 0 });
    expect(skipped.targets).toEqual(["Legacy"]);
    expect(skipped.skipped).toEqual([{ target: "FeatureUs", files: 1 }]);
    const lines = xcconfigLines(plan);
    expect(lines).toContain("WARMBUILD_TYPECHECK_TARGET_FeatureUs = $(WARMBUILD_TYPECHECK_FLAGS_$(SWIFT_TREAT_WARNINGS_AS_ERRORS:default=NO))");
    expect(lines.at(-1)).toBe("OTHER_SWIFT_FLAGS = $(inherited) $(WARMBUILD_TYPECHECK_TARGET_$(TARGET_NAME:c99extidentifier))");
    expect(lines[0]).toBe("WARMBUILD_TYPECHECK_FLAGS_NO = -Xfrontend -warn-long-function-bodies=100 -Xfrontend -warn-long-expression-type-checking=100");
    expect(xcconfigLines({ ...plan, targets: [] })).toEqual([]);
    expect(c99("My-App Widget")).toBe("My_App_Widget");
    const decode = Schema.decodeUnknownSync(TypecheckPlan);
    expect(decode(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    }),
  );

  it.effect("leaves out packages and projects that make warnings errors", () =>
    Effect.gen(function* () {
    const strictPackage = PACKAGE.replace('.target(name: "FeatureUs")', '.target(name: "FeatureUs", swiftSettings: [.unsafeFlags(["-warnings-as-errors"])])');
    const repo = pullRequestRepo(
      { "packages/features/Package.swift": strictPackage, "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_BASE },
      { "packages/features/Sources/FeatureUs/ListScreen.swift": SCREEN_HEAD },
    );
    expect((yield* planIn("pull_request", { repo })).off).toMatch(/treat warnings as errors/);
    const project = pullRequestRepo(
      { "project.yml": "settings:\n  OTHER_SWIFT_FLAGS: -warnings-as-errors\ntargets:\n  App:\n    sources: [App]\n", "App/A.swift": "let a = 1\n" },
      { "App/A.swift": "let a = 2\n" },
    );
    expect((yield* planIn("pull_request", { repo: project })).off).toMatch(/project\.yml treats warnings as errors/);
    }),
  );

  it("knows the targets of synchronized folders and of Sources phases in an .xcodeproj", () => {
    const pbx = `// !$*UTF8*$!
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
    const files: Record<string, string> = { "ios/My.xcodeproj/project.pbxproj": pbx };
    const index = targetIndex(Object.keys(files), (p) => files[p] ?? null);
    expect(index.targetsOf("ios/App/Views/Home.swift")).toEqual(["My App"]);
    expect(index.targetsOf("ios/Legacy/Old.swift")).toEqual(["My App"]);
    expect(index.targetsOf("ios/Other/New.swift")).toEqual([]);
  });

  it("reads the changed lines of a diff", () => {
    const diff = ["diff --git a/a.swift b/a.swift", "--- a/a.swift", "+++ b/a.swift", "@@ -3 +3,2 @@", "-x", "+y", "+z", "@@ -10,2 +11,0 @@", "diff --git a/n.swift b/n.swift", "--- /dev/null", "+++ b/n.swift", "@@ -0,0 +1,4 @@"].join("\n");
    expect(Object.fromEntries(changedRanges(diff))).toEqual({ "a.swift": { ranges: [[3, 4]], added: false }, "n.swift": { ranges: [[1, 4]], added: true } });
  });

  it("finds a declaration's body and which of the same name it is", () => {
    // ListScreen's body: the getter's location is its opening brace (line 19).
    expect(bodyRange(SCREEN_HEAD, 19, 23)).toEqual([19, 24]);
    expect(bodyRange(SCREEN_HEAD, 12, 7)).toEqual([12, 12]);
    expect(nthDeclaration(SCREEN_HEAD, "getter for property 'body'", 19)).toBe(1);
    expect(nthDeclaration(SCREEN_HEAD, "getter for property 'body'", 4)).toBe(0);
  });
});

const reportWith = (builds: CiReport["builds"], extra: Partial<CiReport> = {}): CiReport => ({
  version: 1,
  job: { workflow: "iOS", job: "app", runId: "1", runAttempt: 1, sha: "abc", ref: "refs/pull/7/merge", event: "pull_request", pr: 7, runner: "", xcode: "Xcode 27.2" },
  startedAt: 0,
  finishedAt: 600_000,
  cache: null,
  builds,
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
  ...extra,
});

const build = (typecheck: NonNullable<CiReport["builds"][number]["typecheck"]>): CiReport["builds"][number] => ({
  title: "Build",
  startedAt: 0,
  wallMs: 100_000,
  status: "complete",
  categories: {},
  rules: [],
  targets: [],
  slowTasks: [],
  cacheHits: 10,
  cacheMisses: 2,
  typecheck,
});

describe("type-check report", () => {
  const ws = () => {
    const repo = mkdtempSync(join(tmpdir(), "wb-ws-"));
    write(repo, { "packages/ios/features/Sources/FeatureUs/ListScreen.swift": SCREEN_HEAD });
    return repo;
  };

  it.effect("marks entries in changed code, and keeps paths inside the checkout only", () =>
    Effect.gen(function* () {
      const repo = ws();
      const plan = join(repo, "plan.json");
      writeFileSync(
        plan,
        JSON.stringify({
          version: 1,
          createdAt: 0,
          base: "b",
          thresholdMs: 100,
          warnMs: 1000,
          targets: ["FeatureUs"],
          files: { "packages/ios/features/Sources/FeatureUs/ListScreen.swift": { ranges: [[11, 13], [18, 22]], added: false } },
          off: null,
          unmapped: [],
        }),
      );
      const raw = summarizeBuild(
        parsedLog(
          slf([
            {
              signature: "SwiftCompile normal arm64 Compiling\\ ListScreen.swift /x (in target 'FeatureUs' from project 'Features')",
              text: [
                `/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:19:23: warning: getter for property 'body' took 1520ms to type-check (limit: 100ms)`,
                `/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:4:23: warning: getter for property 'body' took 240ms to type-check (limit: 100ms)`,
                `${repo}/packages/ios/features/Sources/FeatureUs/ListScreen.swift:12:21: warning: getter for property 'total' took 150ms to type-check (limit: 100ms)`,
                "/Users/someone/elsewhere/Generated.swift:1:1: warning: global function 'g()' took 300ms to type-check (limit: 100ms)",
              ].join("\r"),
            },
          ]),
        ),
      );
      const { builds, run, changed } = yield* inReport(finishTypecheck([raw], repo, plan));
      expect(changed).toEqual(["packages/ios/features/Sources/FeatureUs/ListScreen.swift"]);
      const byLine = Object.fromEntries(builds[0]!.typecheck!.map((e) => [`${e.file}:${e.line}`, e]));
      expect(byLine["packages/ios/features/Sources/FeatureUs/ListScreen.swift:19"]).toMatchObject({ changed: true, added: false, nth: 1 });
      expect(byLine["packages/ios/features/Sources/FeatureUs/ListScreen.swift:4"]).toMatchObject({ changed: false, nth: 0 });
      expect(byLine["packages/ios/features/Sources/FeatureUs/ListScreen.swift:12"]).toMatchObject({ changed: true, added: true });
      expect(byLine["Generated.swift:1"]).toMatchObject({ changed: false });
      expect(run).toEqual({ thresholdMs: 100, warnMs: 1000, targets: ["FeatureUs"], off: null, base: "b" });

      const report = reportWith(builds, { typecheck: run });
      // An earlier pull request timed the same body unchanged at 300 ms.
      const diff = typecheckDiff(report, [{ file: "packages/ios/features/Sources/FeatureUs/ListScreen.swift", name: "getter for property 'body'", nth: 1, ms: 300, jobs: 3 }]);
      expect(diff.addedMs).toBe(1220 + 150);
      expect(diff.unknown).toBe(0);
      const md = typecheckMarkdown(report, [{ file: "packages/ios/features/Sources/FeatureUs/ListScreen.swift", name: "getter for property 'body'", nth: 1, ms: 300, jobs: 3 }]);
      expect(md).toContain("This pull request added about **1.4 s** of type-checking");
      expect(md).toContain("`packages/ios/features/Sources/FeatureUs/ListScreen.swift:19` getter for property 'body', 1.5 s (+1.2 s against the base branch)");
      expect(md).toMatch(/\| `packages\/ios\/features\/Sources\/FeatureUs\/ListScreen.swift:19` \| getter for property 'body' \| 1.5 s \| 300 ms \| changed, :warning: slow \|/);
      expect(markdown(report, [], { typecheckBaselines: [] })).toContain("#### Type-checking");
      // Without any earlier time the body has nothing to compare with.
      expect(typecheckMarkdown(report, null)).toContain("1 changed function has no earlier time");
      expect(typecheckAnnotations(report)).toEqual([
        "::warning file=packages/ios/features/Sources/FeatureUs/ListScreen.swift,line=19,title=Slow type-check::getter for property 'body' takes 1.5 s to type-check. Long expressions, literals without types and big result-builder bodies are the usual cause; add types or split it.",
      ]);
    }),
  );

  it("reports where the compiler gave up, without any timing", () => {
    const report = reportWith([build([{ file: "packages/ios/features/Sources/FeatureUs/ListScreen.swift", line: 104, column: 15, kind: "error", name: "", ms: 0, target: "FeatureUs" }])]);
    expect(typecheckMarkdown(report, null)).toContain(":x: `packages/ios/features/Sources/FeatureUs/ListScreen.swift:104` (FeatureUs): the compiler gave up");
    expect(typecheckAnnotations(report)[0]).toMatch(/^::error file=packages\/ios\/features\/Sources\/FeatureUs\/ListScreen.swift,line=104,col=15,title=Type-check gave up::/);
    const f = findings([report]).find((x) => x.kind === "typecheck-errors");
    expect(f?.items).toEqual([{ name: "packages/ios/features/Sources/FeatureUs/ListScreen.swift:104", value: "PR #7" }]);
  });

  it("finds the slowest functions over recent jobs and the times to compare changes with", () => {
    const e = (ms: number, changed: boolean) => ({ file: "A.swift", line: 10, column: 3, kind: "function" as const, name: "getter for property 'body'", ms, target: "App", nth: 0, changed });
    const reports = [reportWith([build([e(2000, true)])]), reportWith([build([e(800, false)])]), reportWith([build([e(900, false)])])];
    const view = typecheckView(reports)!;
    expect(view.slowest[0]).toMatchObject({ ms: 900, maxMs: 2000, jobs: 3 });
    expect(view.baselines).toEqual([{ file: "A.swift", name: "getter for property 'body'", nth: 0, ms: 850, jobs: 2 }]);
    expect(findings(reports).find((f) => f.kind === "slow-typecheck")?.items[0]).toEqual({ name: "A.swift:10 getter for property 'body'", value: "0.9 s (median of 3)" });
  });
});

describe("declaration bodies", () => {
  it("ends at the closing brace, at the declaration's line without a body, at the end unclosed", () => {
    const source = "struct A {\n  func f() {\n    if x { y() }\n  }\n  var v: Int\n\n  func g() {\n";
    expect(bodyRange(source, 2, 3)).toEqual([2, 4]);
    expect(bodyRange(source, 5, 3)).toEqual([5, 5]);
    expect(bodyRange(source, 7, 3)).toEqual([7, 7]);
    // A brace inside a string or comment does not close the body.
    expect(bodyRange('func h() { let s = "}" // }\n}\n', 1, 1)).toEqual([1, 2]);
  });
});
