import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { classifyNote } from "@warmbuild/api/Cacheability";
import type { CiReport } from "@warmbuild/api/CiReport";
import { findings } from "@warmbuild/api/Findings";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { summarizeBuild } from "../src/build-summary.ts";
import { markdown } from "../src/report-summary.ts";
import { packagesOf } from "@warmbuild/xcode/swift-packages";
import { inReport, parsedLog } from "./report-harness.ts";
import { slf } from "./slf.ts";

// What Xcode 27.2 printed for a package built with COMPILATION_CACHE_ENABLE_CACHING=YES,
// SWIFT_ENABLE_EXPLICIT_MODULES=NO and CLANG_ENABLE_EXPLICIT_MODULES=NO: once per target, on the build.
const CLANG_IMPLICIT = "Compile caching is not supported with implicit modules; enable CLANG_ENABLE_EXPLICIT_MODULES (in target 'C' from project 'T')";
const SWIFT_IMPLICIT = "swift compiler caching requires explicit module build (SWIFT_ENABLE_EXPLICIT_MODULES=YES) (in target 'T' from project 'T')";

const task = (rule: string, target: string, text: string, start = 800_000_001) => ({ signature: `${rule} normal arm64 /x/${target}.file (in target '${target}' from project 'T')`, text, start });

describe("cacheability", () => {
  it("names the setting or flag and the fix for each message", () => {
    expect(classifyNote(SWIFT_IMPLICIT)).toMatchObject({ kind: "setting", what: "SWIFT_ENABLE_EXPLICIT_MODULES = NO", message: "swift compiler caching requires explicit module build (SWIFT_ENABLE_EXPLICIT_MODULES=YES)" });
    expect(classifyNote(`warning: ${CLANG_IMPLICIT}`)).toMatchObject({ kind: "setting", what: "CLANG_ENABLE_EXPLICIT_MODULES = NO" });
    expect(classifyNote("error: passing incompatible option '-fmodules-cache-path=/x' with '-fcas-include-tree'")).toMatchObject({ kind: "flag", what: "-fmodules-cache-path=/x" });
    expect(classifyNote("warning: caching disabled because -fmodules is enabled")).toMatchObject({ kind: "flag", what: "-fmodules" });
    expect(classifyNote("warning: caching disabled because assembler language mode is enabled")).toMatchObject({ kind: "other", what: "assembly sources" });
    expect(classifyNote("warning: unused variable 'cache'")).toBeNull();
  });

  it("counts compile tasks without a cache result per target, with the reasons Xcode gave", () => {
    const b = summarizeBuild(
      parsedLog(
        slf(
          [
            task("SwiftCompile", "T", "/x/A.swift:1:1: warning: something"),
            task("SwiftEmitModule", "T", ""),
            task("CompileC", "C", ""),
            task("SwiftCompile", "App", "Cache hit"),
            task("SwiftEmitModule", "App", "Cache miss"),
            task("SwiftDriver", "App", ""),
            task("CompileMetalFile", "App", ""),
          ],
          [CLANG_IMPLICIT, SWIFT_IMPLICIT, "Some unrelated warning"],
        ),
      ),
    );
    expect(b.cacheability).toMatchObject({ cacheable: 2, uncacheable: 3 });
    expect(b.cacheability!.targets).toEqual([
      { target: "T", cacheable: 0, uncacheable: 2 },
      { target: "C", cacheable: 0, uncacheable: 1 },
    ]);
    expect(b.cacheability!.reasons.map((r) => [r.target, r.what, r.tasks])).toEqual([
      ["T", "SWIFT_ENABLE_EXPLICIT_MODULES = NO", 2],
      ["C", "CLANG_ENABLE_EXPLICIT_MODULES = NO", 1],
    ]);
  });

  it("reads a log whose warnings point at the project file", () => {
    const b = summarizeBuild(
      parsedLog(
        slf([task("SwiftCompile", "T", "")], [SWIFT_IMPLICIT], {
          projectLocation: "file:///src/App.xcodeproj/",
        }),
      ),
    );
    expect(b.cacheability!.reasons.map((r) => r.what)).toEqual([
      "SWIFT_ENABLE_EXPLICIT_MODULES = NO",
    ]);
  });

  it("says when no task used the cache at all", () => {
    const b = summarizeBuild(parsedLog(slf([task("SwiftCompile", "App", ""), task("CompileC", "App", "")])));
    expect(b.cacheability!.reasons).toEqual([expect.objectContaining({ what: "COMPILATION_CACHE_ENABLE_CACHING", tasks: 2 })]);
  });

  it("points at a Run Script phase before a target that misses in a warm build", () => {
    const hits = Array.from({ length: 10 }, (_, i) => task("SwiftCompile", `Lib${i}`, "Cache hit"));
    const b = summarizeBuild(
      parsedLog(
        slf([
          ...hits,
          { signature: "PhaseScriptExecution Stamp\\ build\\ number /x/Script.sh (in target 'App' from project 'T')", text: "", start: 800_000_020 },
          task("SwiftCompile", "App", "Cache miss", 800_000_022),
          task("SwiftEmitModule", "App", "Cache miss", 800_000_022),
          task("SwiftCompile", "Other", "Cache miss", 800_000_022),
        ]),
      ),
    );
    expect(b.cacheability!.scriptTargets).toEqual(["App"]);
  });
});

const report = (o: { packages?: CiReport["packages"]; builds?: CiReport["builds"] }): CiReport => ({
  version: 1,
  job: { workflow: "iOS", job: "app", runId: "1", runAttempt: 1, sha: "s", ref: "refs/heads/main", event: "push", pr: null, runner: "", xcode: "" },
  startedAt: 0,
  finishedAt: 300_000,
  cache: null,
  builds: o.builds ?? [],
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
  ...(o.packages !== undefined ? { packages: o.packages } : {}),
});

describe("package resolution", () => {
  it.effect("reads Logs/Package and counts remote pins", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "warmbuild-pkg-"));
      const dd = join(root, "DerivedData");
      mkdirSync(join(dd, "Logs/Package"), { recursive: true });
      // A cold `xcodebuild -resolvePackageDependencies` of Alamofire and swift-collections (Xcode 27.2).
      copyFileSync(join(import.meta.dirname, "fixtures/package-resolve-cold.xcactivitylog"), join(dd, "Logs/Package/resolve.xcactivitylog"));
      const ws = join(root, "app");
      mkdirSync(join(ws, "App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm"), { recursive: true });
      writeFileSync(
        join(ws, "App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"),
        JSON.stringify({
          pins: [
            { identity: "alamofire", kind: "remoteSourceControl", location: "https://github.com/Alamofire/Alamofire.git" },
            { identity: "swift-collections", kind: "remoteSourceControl", location: "https://github.com/apple/swift-collections" },
            { identity: "core", kind: "localSourceControl", location: "/x/core" },
          ],
          version: 3,
        }),
      );
      execFileSync("git", ["init", "-q", ws]);
      execFileSync("git", ["-C", ws, "add", "-A"]);
      const p = (yield* inReport(packagesOf([dd], 0, ws))).packages!;
      expect(p.remotePins).toBe(2);
      expect(p.resolveMs).toBe(10_355);
      // Fetching both (side by side, 3.3 and 3.9 s), then the working copies and checkouts.
      expect(p.fetchMs).toBeGreaterThan(4_000);
      expect(p.fetchMs).toBeLessThan(5_500);
      expect(markdown(report({ packages: p }), [])).toContain("Swift packages: resolved in 10 s, 4.");
    }),
  );

  it("suggests a package cache only for remote packages that take 20 s or more", () => {
    const slow = report({ packages: { resolveMs: 40_000, fetchMs: 31_000, remotePins: 18 } });
    const f = findings([slow, slow]).find((x) => x.kind === "package-fetch")!;
    expect(f.title).toBe("Swift packages take 31 s to fetch in every job");
    expect(f.fix).toContain("actions/cache");
    expect(f.fix).toContain("Action 1.13");
    expect(f.fix).toContain("-clonedSourcePackagesDirPath SourcePackages");
    // Local packages only (billet: 14 s resolving, most of it Simulator discovery), or fast fetches.
    const local = report({ packages: { resolveMs: 14_000, fetchMs: 0, remotePins: 0 } });
    expect(findings([local, local]).some((x) => x.kind === "package-fetch")).toBe(false);
    const fast = report({ packages: { resolveMs: 12_000, fetchMs: 5_000, remotePins: 2 } });
    expect(findings([fast, fast]).some((x) => x.kind === "package-fetch")).toBe(false);
    expect(findings([slow]).some((x) => x.kind === "package-fetch")).toBe(false);
  });

  it("reports uncacheable tasks in the findings and the summary", () => {
    const build = summarizeBuild(
      parsedLog(
        slf(
          [
            ...Array.from({ length: 20 }, () => task("SwiftCompile", "RNPod", "")),
            ...Array.from({ length: 30 }, () => task("SwiftCompile", "App", "Cache hit")),
          ],
          [SWIFT_IMPLICIT.replace("'T'", "'RNPod'")],
        ),
      ),
    );
    const r = report({ builds: [build] });
    const f = findings([r]).find((x) => x.kind === "uncacheable")!;
    expect(f.title).toBe("40% of compile tasks can't use the cache");
    expect(f.detail).toBe("In the newest job, 20 of 50 compile tasks ran without the compilation cache, for 1 reason Xcode named.");
    expect(f.items[0]).toMatchObject({ name: "SWIFT_ENABLE_EXPLICIT_MODULES = NO" });
    expect(f.items[0]!.value).toContain("20 tasks in RNPod");
    expect(f.fix).toContain("React Native below 0.87");
    expect(markdown(r)).toContain("20 of 50 compile tasks (40%) could not use the cache; see the findings.");
  });
});
