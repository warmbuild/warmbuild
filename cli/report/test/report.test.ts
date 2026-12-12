import type { CiReport } from "@warmbuild/api/CiReport";
import { findings, timeSplit } from "@warmbuild/api/Findings";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { cpSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { gunzipSync, gzipSync } from "node:zlib";
import { join } from "node:path";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { summarizeBuild } from "../src/build-summary.ts";
import { categoryOf, ruleOf } from "../src/build-tasks.ts";
import { activityLogFromXcresult } from "../src/xcresult-activity-log.ts";
import { scanCatalogs } from "@warmbuild/xcode/catalogs";
import { collect } from "../src/report.ts";
import { fit } from "../src/report-fit.ts";
import { markdown } from "../src/report-summary.ts";
import { summarizeTests } from "../src/test-summary.ts";
import { inReport, parsedLog } from "./report-harness.ts";

// Logs and xcresulttool output from runs of the fixture on GitHub macOS runners (Xcode 26.6 unless
// named otherwise).
const fixtures = join(import.meta.dirname, "fixtures");
const log = (name: string) => readFileSync(join(fixtures, name));
const xcresult = (name: string) => JSON.parse(readFileSync(join(fixtures, `xcresult-${name}.json`), "utf8"));

describe("build logs", () => {
  it("reads Xcode 26 logs and counts the same cache hits and misses xcodebuild printed", () => {
    const macos = summarizeBuild(parsedLog(log("test-macos.xcactivitylog")));
    expect(macos.title).toBe("Testing project Fixture with scheme FixtureTests");
    expect(macos.status).toBe("complete");
    expect([macos.cacheHits, macos.cacheMisses]).toEqual([108, 6]);
    const ios = summarizeBuild(parsedLog(log("test-ios.xcactivitylog")));
    expect([ios.cacheHits, ios.cacheMisses]).toEqual([7, 6]);
    expect(ios.targets.map((t) => t.name).sort()).toEqual(["FixtureAppTests", "FixtureKit", "FixtureMath"]);
  });

  // build-ios-xcode27: the fixture app's first build with Xcode 27.2 (log format 13), every task a
  // miss. xcresulttool's build log of the same build has the same 12 SwiftCompile tasks.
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
    const fromBundle = summarizeBuild(activityLogFromXcresult(JSON.parse(readFileSync(join(fixtures, "xcresult-build-FixtureTests.json"), "utf8"))));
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
    for (const t of b.slowTasks) expect(t.item).not.toMatch(/[A-Za-z0-9_-]{32,}/);
  });

  it("measures the wall time a target's Swift tasks ran, its batches side by side", () => {
    const task = (signature: string, startTime: number, duration: number) => ({ title: signature, startTime, duration, commandInvocationDetails: { commandDetails: signature, emittedOutput: "Cache miss\n" } });
    const t = "(in target 'App' from project 'App')";
    const b = summarizeBuild(
      activityLogFromXcresult({
        title: "Build",
        startTime: 800_000_000,
        duration: 100,
        subsections: [
          task(`SwiftDriver App normal arm64 ${t}`, 800_000_000, 2),
          task(`SwiftEmitModule normal arm64 Emitting\\ module\\ for\\ App ${t}`, 800_000_002, 5),
          task(`SwiftCompile normal arm64 Compiling\\ A.swift ${t}`, 800_000_002, 20),
          task(`SwiftCompile normal arm64 Compiling\\ B.swift ${t}`, 800_000_003, 25),
          task(`CompileMetalFile /x/Shader.metal ${t}`, 800_000_040, 5),
          task(`SwiftCompile normal arm64 Compiling\\ C.swift ${t}`, 800_000_050, 10),
        ],
      }),
    );
    const app = b.targets.find((x) => x.name === "App")!;
    expect(app.compileMs).toBe(67_000);
    // 0–28 s and 50–60 s; the shader is not Swift.
    expect(app.swiftWallMs).toBe(38_000);
  });

  it("sorts tasks into kinds", () => {
    const t = (signature: string, head = "", title = "") => categoryOf(ruleOf(signature), { signature, head, title });
    expect(t("SwiftCompile normal arm64 x.swift", "Cache miss")).toBe("compile");
    expect(t("SwiftCompile normal arm64 x.swift", "Cache hit")).toBe("cache");
    expect(t("SwiftCachingKeyQuery abc")).toBe("cache");
    expect(t("CompileAssetCatalogVariant thinned /x/App.app /x/Assets.xcassets")).toBe("assets");
    expect(t("Ld /x/App normal")).toBe("link");
    expect(t("PhaseScriptExecution Lint /x/script.sh")).toBe("scripts");
    expect(t("eyJibHVlcHJpbnRQcm92aWRlcl9wcm92aWRlckZpbGVQYXRoU3RyaW5n")).toBe("other");
  });
});

describe("result bundles", () => {
  it("finds the Simulator wait, the teardown and a test that passed on retry", () => {
    const run = summarizeTests(xcresult("FixtureAppTests"));
    expect(run.destination).toBe("iPhone 17 Pro, iOS Simulator 26.5");
    expect(run.waitMs).toBeGreaterThan(40_000);
    expect(run.afterMs).toBeGreaterThan(60_000);
    expect(run.testMs).toBeLessThan(10_000);
    expect(run.flaky).toBe(1);
    expect(run.cases[0]).toMatchObject({ id: "FixtureAppTests/CatalogTests/testPassesOnRetry", runs: 2, failures: 1, result: "Passed" });
    expect(run.cases.find((c) => c.id.endsWith("testLargeSampleIsSlow"))!.ms).toBeGreaterThan(1900);
  });

  it("reads macOS test runs too", () => {
    const run = summarizeTests(xcresult("FixtureTests"));
    expect([run.passed, run.failed, run.flaky, run.total]).toEqual([2, 0, 0, 2]);
    expect(run.waitMs).toBeLessThan(5_000);
  });
});

describe("asset catalogs", () => {
  it.effect("counts vector images with Preserve Vector Data", () =>
    Effect.gen(function* () {
      const [catalog] = yield* inReport(scanCatalogs(join(import.meta.dirname, "../../../fixtures/ios")));
      expect(catalog).toMatchObject({ path: "App/Assets.xcassets", images: 12, svg: 12, pdf: 0, vectorPreserved: 12 });
    }),
  );
});

const fakeXcrun = (args: ReadonlyArray<string>) => {
  if (args[0] === "xcodebuild") return "Xcode 26.6\nBuild version 17F00\n";
  const bundle = args[args.indexOf("--path") + 1]!;
  if (bundle.includes("Build-Only")) {
    if (args.includes("summary")) return JSON.stringify({ title: "Build", totalTestCount: 0, passedTests: 0 });
    if (args.includes("tests")) return JSON.stringify({ testNodes: [] });
    if (!args.includes("build")) return undefined;
    const log = JSON.parse(readFileSync(join(fixtures, "xcresult-build-FixtureTests.json"), "utf8"));
    const shift = (x: { startTime: number }) => ({ ...x, startTime: x.startTime - 120 });
    return JSON.stringify({ ...shift(log), title: "Building project Fixture with scheme Fixture", subsections: log.subsections.map(shift) });
  }
  const data = xcresult(bundle.includes("FixtureAppTests") ? "FixtureAppTests" : "FixtureTests");
  const what = args.slice(2, 4).join(" ");
  if (what === "test-results summary") return JSON.stringify(data.summary);
  if (what === "test-results tests") return JSON.stringify(data.tests);
  if (args.includes("action")) return JSON.stringify(data.actionLog);
  if (args.includes("build")) return bundle.includes("FixtureTests") ? readFileSync(join(fixtures, "xcresult-build-FixtureTests.json"), "utf8") : JSON.stringify(data.buildLog);
  return undefined;
};

const collected = (budgetMs?: number) => {
  const temp = mkdtempSync(join(tmpdir(), "warmbuild-report-"));
  const dd = join(temp, "dd");
  mkdirSync(join(dd, "Logs/Build"), { recursive: true });
  for (const f of ["test-macos.xcactivitylog", "test-ios.xcactivitylog"]) cpSync(join(fixtures, f), join(dd, "Logs/Build", f));
  mkdirSync(join(temp, "Build-Only.xcresult"), { recursive: true });
  for (const name of ["Test-FixtureTests-1.xcresult", "Test-FixtureAppTests-2.xcresult"]) mkdirSync(join(dd, "Logs/Test", name), { recursive: true });
  const since = Date.now() - 60_000;
  return inReport(collect({ since, workspace: join(import.meta.dirname, "../../../fixtures/ios"), roots: [temp] }), {
    now: since + 10 * 60_000,
    env: { GITHUB_REF: "refs/pull/7/merge", GITHUB_JOB: "app", GITHUB_RUN_ID: "99", GITHUB_EVENT_NAME: "pull_request" },
    xcrun: fakeXcrun,
    ...(budgetMs === undefined ? {} : { budgetMs }),
  });
};

describe("collect", () => {
  it.effect("assembles a report from DerivedData below the roots", () =>
    Effect.gen(function* () {
      const r = yield* collected();
      // Two .xcactivitylogs and a build-only bundle (-resultBundlePath); the FixtureTests bundle's
      // build log is the same build as its .xcactivitylog and counts once.
      expect(r.builds.map((b) => b.title)).toEqual([
        "Building project Fixture with scheme Fixture",
        "Testing project Fixture with scheme FixtureTests",
        "Testing project Fixture with scheme FixtureAppTests",
      ]);
      expect(r.tests.map((t) => t.title).sort()).toEqual(["Test - FixtureAppTests", "Test - FixtureTests"]);
      expect(r.catalogs[0]!.vectorPreserved).toBe(12);
      expect(r.job).toMatchObject({ pr: 7, job: "app", runId: "99", xcode: "Xcode 26.6 Build version 17F00" });
      expect(r.problems).toEqual([]);
    }),
  );

  it.effect("skips the result bundles that do not fit the budget and says so", () =>
    Effect.gen(function* () {
      const r = yield* collected(0);
      expect(r.tests).toEqual([]);
      expect(r.builds.map((b) => b.title)).toEqual(["Testing project Fixture with scheme FixtureTests", "Testing project Fixture with scheme FixtureAppTests"]);
      expect(r.problems).toHaveLength(3);
      for (const p of r.problems) expect(p).toMatch(/: test results skipped: xcresulttool slow \(budget 0 s; raise it with report-budget\)$/);
    }),
  );

  it.effect("puts every minute of the job somewhere", () =>
    Effect.gen(function* () {
      const r = yield* collected();
      const split = timeSplit(r);
      const total = Object.values(split).reduce((a, b) => a + b, 0);
      expect(split.waiting).toBeGreaterThan(100_000);
      expect(Math.abs(total - (r.finishedAt - r.startedAt))).toBeLessThan(1000);
    }),
  );

  it.effect("writes a summary with findings", () =>
    Effect.gen(function* () {
      const text = markdown(yield* collected());
      expect(text).toContain("Where this job's minutes went");
      expect(text).toContain("Tests wait");
      expect(text).toContain("flaky test");
      expect(text).toContain("FixtureAppTests/CatalogTests/testPassesOnRetry");
    }),
  );

  it.effect("says how much of Compile is planning when the build came from the cache", () =>
    Effect.gen(function* () {
      const base = yield* collected();
      const compile = { tasks: 60, taskMs: 100_000, wallMs: 50_000, soleMs: 30_000, shareMs: 40_000 };
      const planned = (hits: number, misses: number): CiReport => ({
        ...base,
        builds: [
          {
            ...base.builds[0]!,
            cacheHits: hits,
            cacheMisses: misses,
            categories: { ...base.builds[0]!.categories, compile },
            rules: [
              { rule: "SwiftDriver", tasks: 10, taskMs: 40_000 },
              { rule: "ScanDependencies", tasks: 40, taskMs: 35_000 },
              { rule: "SwiftCompile", tasks: 10, taskMs: 25_000 },
            ],
          },
        ],
      });
      // 75 of 100 s of compile task time is planning: 30 of the row's 40 s.
      expect(markdown(planned(990, 10))).toContain("About 30 s of the 40 s under Compile is Xcode");
      expect(markdown(planned(100, 900))).not.toContain("under Compile");
    }),
  );

  it.effect("drops detail until a report fits the upload limit", () =>
    Effect.gen(function* () {
      const r = yield* collected();
      const huge: CiReport = { ...r, tests: r.tests.map((t) => ({ ...t, cases: Array.from({ length: 60 }, (_, i) => ({ ...t.cases[0]!, id: `${"x".repeat(250)}${i}` })) })) };
      const many: CiReport = { ...huge, builds: Array.from({ length: 20 }, () => r.builds[0]!), tests: Array.from({ length: 20 }, () => huge.tests[0]!) };
      expect(Buffer.byteLength(JSON.stringify(fit(many)))).toBeLessThanOrEqual(256 * 1024);
    }),
  );
});

const report = (overrides: Partial<CiReport> = {}) =>
  Effect.map(collected(), (r): CiReport => ({ ...r, ...overrides }));

describe("findings", () => {
  it.effect("estimates the saving from vector images by their share of the catalog", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const withAssets: CiReport = {
        ...base,
        builds: base.builds.map((b) => ({ ...b, categories: { ...b.categories, assets: { tasks: 2, taskMs: 300_000, wallMs: 120_000, soleMs: 100_000, shareMs: 110_000 } } })),
        catalogs: [{ path: "App/Assets.xcassets", images: 250, svg: 195, pdf: 0, vectorPreserved: 195, bytes: 4e6 }],
        cars: [{ product: "App.app", bytes: 31.6e6 }],
      };
      const f = findings([withAssets]).find((x) => x.kind === "assets")!;
      expect(f.title).toContain("195 vector images");
      // 100 s per build where only asset tasks ran, 195 of 250 images.
      expect(f.saveMs).toBe(Math.round(base.builds.length * 100_000 * (195 / 250)));
      expect(f.detail).toContain("31.6 MB");
    }),
  );

  it.effect("flags targets that keep missing in otherwise warm builds", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const b = base.builds[0]!;
      const missing: CiReport = {
        ...base,
        builds: [{ ...b, cacheHits: 500, cacheMisses: 40, targets: [...b.targets, { name: "Generated", tasks: 40, taskMs: 90_000, compileMs: 90_000, cacheHits: 0, cacheMisses: 40 }] }],
      };
      const f = findings([missing, missing, missing]).find((x) => x.kind === "cache-misses")!;
      expect(f.items[0]!.name).toBe("Generated");
      expect(f.saveMs).toBeGreaterThan(10_000);
    }),
  );

  it.effect("says when the compiler crashed instead of reporting an error", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const crash = { file: "Sources/Bar.swift", line: 391, target: "Kit", hidesDiagnostic: true };
      const crashed = (hidesDiagnostic: boolean): CiReport => ({
        ...base,
        builds: [{ ...base.builds[0]!, compilerCrashes: [{ ...crash, hidesDiagnostic }] }],
      });
      const hidden = findings([crashed(true)]).find((x) => x.kind === "compiler-crash")!;
      expect(hidden.title).toBe("The Swift compiler crashed instead of printing 1 diagnostic");
      expect(hidden.fix).toContain("env -u XCODE_XCCONFIG_FILE");
      expect(hidden.items).toEqual([{ name: "Sources/Bar.swift:391", value: "in Kit" }]);
      const plain = findings([crashed(false)]).find((x) => x.kind === "compiler-crash")!;
      expect(plain.title).toBe("The Swift compiler crashed in 1 place");
      // An older job's crash is not this job's.
      expect(findings([base, crashed(true)]).some((x) => x.kind === "compiler-crash")).toBe(false);
    }),
  );

  it.effect("adds up small targets that miss build after build, and ignores one build", () =>
    Effect.gen(function* () {
      const base = yield* report();
      const b = base.builds[0]!;
      // Compile time as wall time, so a target's misses cost its compile time.
      const compile = { tasks: 100, taskMs: 60_000, wallMs: 60_000, soleMs: 60_000, shareMs: 60_000 };
      const small = ["Secrets", "Account", "Images", "NewsBlur"].map((name) => ({
        name,
        tasks: 12,
        taskMs: 4_000,
        compileMs: 4_000,
        cacheHits: 0,
        cacheMisses: 12,
      }));
      const missing: CiReport = {
        ...base,
        builds: [
          {
            ...b,
            categories: { ...b.categories, compile },
            cacheHits: 500,
            cacheMisses: 48,
            targets: small,
          },
        ],
      };
      expect(findings([missing]).find((x) => x.kind === "cache-misses")).toBeUndefined();
      const f = findings([missing, missing, missing]).find((x) => x.kind === "cache-misses")!;
      expect(f.items.map((item) => item.name).sort()).toEqual(
        [...small.map((t) => t.name)].sort(),
      );
      expect(f.saveMs).toBe(16_000);
      expect(f.fix).toContain("scheme pre-action");
    }),
  );

  it.effect("finds nothing to fix in a fast, clean job", () =>
    Effect.gen(function* () {
      const clean: CiReport = { ...(yield* report()), tests: [], catalogs: [], cars: [], builds: [] };
      expect(findings([clean])).toEqual([]);
    }),
  );
});
