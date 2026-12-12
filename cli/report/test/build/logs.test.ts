import { describe, expect, it } from "@effect/vitest";
import { Result } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { summarizeBuild } from "../../src/build/summary.ts";
import { categoryOf, ruleOf } from "../../src/build/tasks.ts";
import { activityLogFromXcresult } from "../../src/build/xcresult-activity-log.ts";
import { fixtures, log } from "../collected-report.ts";
import { parsedLog } from "../report-harness.ts";

const xcresultTask = (signature: string, startTime: number, duration: number) => ({
  title: signature,
  startTime,
  duration,
  commandInvocationDetails: { commandDetails: signature, emittedOutput: "Cache miss\n" },
});

describe("build logs", () => {
  it("reads Xcode 26 logs and counts the same cache hits and misses xcodebuild printed", () => {
    const macos = summarizeBuild(parsedLog(log("test-macos.xcactivitylog")));
    expect(macos.title).toBe("Testing project Fixture with scheme FixtureTests");
    expect(macos.status).toBe("complete");
    expect([macos.cacheHits, macos.cacheMisses]).toEqual([108, 6]);
    const ios = summarizeBuild(parsedLog(log("test-ios.xcactivitylog")));
    expect([ios.cacheHits, ios.cacheMisses]).toEqual([7, 6]);
    expect(ios.targets.map((t) => t.name).sort()).toEqual([
      "FixtureAppTests",
      "FixtureKit",
      "FixtureMath",
    ]);
  });

  it("reads Xcode 27 logs to the end, with each target's compile tasks and cache results", () => {
    const b = summarizeBuild(parsedLog(log("build-ios-xcode27.xcactivitylog")));
    expect(b.status).toBe("complete");
    expect([b.cacheHits, b.cacheMisses]).toEqual([0, 218]);
    expect(b.rules.find((r) => r.rule === "SwiftCompile")?.tasks).toBe(12);
    const app = b.targets.find((t) => t.name === "Fixture")!;
    expect([app.cacheHits, app.cacheMisses]).toEqual([0, 8]);
    expect(app.compileMs).toBeGreaterThan(10_000);
  });

  it("rejects a log it stops reading before the end", () => {
    const bytes = gunzipSync(log("build-ios-xcode27.xcactivitylog"));
    const parsed = parseActivityLog(gzipSync(Buffer.concat([bytes, Buffer.from("0#0#")])));
    expect(Result.isFailure(parsed) && parsed.failure.message).toMatch(/continues after its end/);
  });

  it("reads the same build from a result bundle's build log", () => {
    const fromBundle = summarizeBuild(
      activityLogFromXcresult(
        JSON.parse(readFileSync(join(fixtures, "xcresult-build-FixtureTests.json"), "utf8")),
      ),
    );
    const fromLog = summarizeBuild(parsedLog(log("test-macos.xcactivitylog")));
    expect([fromBundle.cacheHits, fromBundle.cacheMisses]).toEqual([108, 6]);
    expect(fromBundle.title).toBe(fromLog.title);
    expect(Math.abs(fromBundle.startedAt - fromLog.startedAt)).toBeLessThan(1000);
    expect(Math.abs(fromBundle.wallMs - fromLog.wallMs)).toBeLessThan(1000);
  });

  it("splits the build's wall time between kinds of work so the shares add up", () => {
    const b = summarizeBuild(parsedLog(log("test-macos.xcactivitylog")));
    const shares = Object.values(b.categories).reduce((a, c) => a + c.shareMs, 0);
    expect(Math.abs(shares - b.wallMs)).toBeLessThan(5);
    for (const c of Object.values(b.categories)) {
      expect(c.soleMs).toBeLessThanOrEqual(c.wallMs + 1);
      expect(c.wallMs).toBeLessThanOrEqual(b.wallMs + 1);
    }
  });

  it("keeps the complete tasks of a log Xcode had not finished writing", () => {
    const parsed = parsedLog(log("truncated.xcactivitylog"));
    expect(parsed.complete).toBe(false);
    expect(parsed.sections.length).toBeGreaterThan(50);
    expect(summarizeBuild(parsed).status).toBe("truncated");
  });

  it("keeps file names, not paths or cache keys", () => {
    const b = summarizeBuild(parsedLog(log("test-macos.xcactivitylog")));
    const text = JSON.stringify(b);
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain("/tmp/");
    for (const t of b.slowTasks) {
      expect(t.item).not.toMatch(/[A-Za-z0-9_-]{32,}/);
    }
  });

  it("measures the wall time a target's Swift tasks ran, its batches side by side", () => {
    const t = "(in target 'App' from project 'App')";
    const b = summarizeBuild(
      activityLogFromXcresult({
        title: "Build",
        startTime: 800_000_000,
        duration: 100,
        subsections: [
          xcresultTask(`SwiftDriver App normal arm64 ${t}`, 800_000_000, 2),
          xcresultTask(
            `SwiftEmitModule normal arm64 Emitting\\ module\\ for\\ App ${t}`,
            800_000_002,
            5,
          ),
          xcresultTask(`SwiftCompile normal arm64 Compiling\\ A.swift ${t}`, 800_000_002, 20),
          xcresultTask(`SwiftCompile normal arm64 Compiling\\ B.swift ${t}`, 800_000_003, 25),
          xcresultTask(`CompileMetalFile /x/Shader.metal ${t}`, 800_000_040, 5),
          xcresultTask(`SwiftCompile normal arm64 Compiling\\ C.swift ${t}`, 800_000_050, 10),
        ],
      }),
    );
    const app = b.targets.find((x) => x.name === "App")!;
    expect(app.compileMs).toBe(67_000);
    expect(app.swiftWallMs).toBe(38_000);
  });

  it("sorts tasks into kinds", () => {
    const t = (signature: string, head = "", title = "") =>
      categoryOf(ruleOf(signature), { signature, head, title });
    expect(t("SwiftCompile normal arm64 x.swift", "Cache miss")).toBe("compile");
    expect(t("SwiftCompile normal arm64 x.swift", "Cache hit")).toBe("cache");
    expect(t("SwiftCachingKeyQuery abc")).toBe("cache");
    expect(t("CompileAssetCatalogVariant thinned /x/App.app /x/Assets.xcassets")).toBe("assets");
    expect(t("Ld /x/App normal")).toBe("link");
    expect(t("PhaseScriptExecution Lint /x/script.sh")).toBe("scripts");
    expect(t("eyJibHVlcHJpbnRQcm92aWRlcl9wcm92aWRlckZpbGVQYXRoU3RyaW5n")).toBe("other");
  });
});
