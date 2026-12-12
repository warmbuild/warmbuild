import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, type FileSystem, Schema } from "effect";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestResult } from "@warmbuild/api";
import type { TestRun } from "@warmbuild/api/CiReport";
import { testCacheOf } from "../src/report-inputs.ts";
import { inReport } from "./report-harness.ts";
import { contentOf, treeHash } from "@warmbuild/testcache/products";
import { normalized } from "@warmbuild/testcache/mach-o-normalization";
import { forcedOff, markdown, Plan, plan } from "@warmbuild/testcache/plan";
import { parseArgs, scopeOf, withFixedNarrowing } from "@warmbuild/testcache/narrowing";
import { keyOf, type KeyInputs } from "@warmbuild/testcache/test-key";
import { testTargets } from "@warmbuild/testcache/xctestrun-targets";
import { matchDevice, parseDestination } from "@warmbuild/testcache/destination";
import { summarizeTests } from "../src/test-summary.ts";

// A 64-bit Mach-O with a UUID, a symbol table holding one debug-map entry (N_OSO, whose value is
// the object file's modification time) and one function symbol, and a code signature.
const machO = (o: { uuid: number; osoTime: number; fnAddress: number; signature: number }) => {
  const header = 32;
  const uuid = 24;
  const symtab = 24;
  const sig = 16;
  const symoff = header + uuid + symtab + sig;
  const sigoff = symoff + 32;
  const b = Buffer.alloc(sigoff + 16);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(3, 16);
  b.writeUInt32LE(uuid + symtab + sig, 20);
  let at = header;
  b.writeUInt32LE(0x1b, at);
  b.writeUInt32LE(uuid, at + 4);
  b.fill(o.uuid, at + 8, at + 24);
  at += uuid;
  b.writeUInt32LE(0x2, at);
  b.writeUInt32LE(symtab, at + 4);
  b.writeUInt32LE(symoff, at + 8);
  b.writeUInt32LE(2, at + 12);
  at += symtab;
  b.writeUInt32LE(0x1d, at);
  b.writeUInt32LE(sig, at + 4);
  b.writeUInt32LE(sigoff, at + 8);
  b.writeUInt32LE(16, at + 12);
  b.writeUInt8(0x66, symoff + 4);
  b.writeBigUInt64LE(BigInt(o.osoTime), symoff + 8);
  b.writeUInt8(0x0f, symoff + 16 + 4);
  b.writeBigUInt64LE(BigInt(o.fnAddress), symoff + 16 + 8);
  b.fill(o.signature, sigoff, sigoff + 16);
  return b;
};

const fat = (slice: Buffer) => {
  const head = Buffer.alloc(8 + 20);
  head.writeUInt32BE(0xcafebabe, 0);
  head.writeUInt32BE(1, 4);
  head.writeUInt32BE(28, 8 + 8);
  head.writeUInt32BE(slice.length, 8 + 12);
  return Buffer.concat([head, slice]);
};

// Runs a hashing step on the real file system.
const onDisk = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

describe("product hashes", () => {
  it("ignore the UUID, the debug map's object times and the signature, nothing else", () => {
    const a = machO({ uuid: 1, osoTime: 1_700_000_000, fnAddress: 0x1000, signature: 7 });
    const b = machO({ uuid: 2, osoTime: 1_700_000_999, fnAddress: 0x1000, signature: 9 });
    const c = machO({ uuid: 1, osoTime: 1_700_000_000, fnAddress: 0x2000, signature: 7 });
    expect(normalized(a).equals(normalized(b))).toBe(true);
    expect(normalized(a).equals(normalized(c))).toBe(false);
    expect(normalized(fat(a)).equals(normalized(fat(b)))).toBe(true);
    expect(normalized(fat(a)).equals(normalized(fat(c)))).toBe(false);
    expect(a.readUInt8(32 + 8)).toBe(1);
    const text = Buffer.from("not a binary");
    expect(normalized(text)).toBe(text);
  });

  it("hash a tree by paths, executable bits and contents, leaving out the skipped directories", async () => {
    const root = mkdtempSync(join(tmpdir(), "wb-tree-"));
    const app = join(root, "App.app");
    mkdirSync(join(app, "PlugIns", "AppTests.xctest"), { recursive: true });
    mkdirSync(join(app, "PlugIns", "OtherTests.xctest"), { recursive: true });
    writeFileSync(join(app, "App"), machO({ uuid: 1, osoTime: 1, fnAddress: 1, signature: 1 }), { mode: 0o755 });
    writeFileSync(join(app, "PlugIns", "AppTests.xctest", "AppTests"), "own");
    writeFileSync(join(app, "PlugIns", "OtherTests.xctest", "OtherTests"), "other v1");
    const skip = (r: string) => r === "PlugIns/OtherTests.xctest";
    const first = (await onDisk(treeHash(app, { skip }))).hash;
    writeFileSync(join(app, "PlugIns", "OtherTests.xctest", "OtherTests"), "other v2");
    writeFileSync(join(app, "App"), machO({ uuid: 5, osoTime: 99, fnAddress: 1, signature: 3 }), { mode: 0o755 });
    expect((await onDisk(treeHash(app, { skip }))).hash).toBe(first);
    writeFileSync(join(app, "PlugIns", "AppTests.xctest", "AppTests"), "own v2");
    expect((await onDisk(treeHash(app, { skip }))).hash).not.toBe(first);
    expect((await onDisk(treeHash(app, { skip }))).files.map(([p]) => p)).toEqual(["App", "PlugIns/AppTests.xctest/AppTests"]);
  });
});

// The products build-for-testing leaves for an app with a unit and a UI test target.
const products = () => {
  const dd = mkdtempSync(join(tmpdir(), "wb-dd-"));
  const root = join(dd, "Build", "Products");
  const sim = join(root, "Debug-iphonesimulator");
  const file = (path: string, text: string) => (mkdirSync(dirname(join(sim, path)), { recursive: true }), writeFileSync(join(sim, path), text));
  file("App.app/App", "app v1");
  file("App.app/PlugIns/AppTests.xctest/AppTests", "unit tests v1");
  file("AppUITests-Runner.app/AppUITests-Runner", "runner");
  file("AppUITests-Runner.app/PlugIns/AppUITests.xctest/AppUITests", "ui tests v1");
  const xctestrun = {
    __xctestrun_metadata__: { FormatVersion: 2 },
    TestConfigurations: [
      {
        Name: "Test Scheme Action",
        TestTargets: [
          {
            BlueprintName: "AppTests",
            TestBundlePath: "__TESTHOST__/PlugIns/AppTests.xctest",
            TestHostPath: "__TESTROOT__/Debug-iphonesimulator/App.app",
            DependentProductPaths: ["__TESTROOT__/Debug-iphonesimulator/App.app", "__TESTROOT__/Debug-iphonesimulator/App.app/PlugIns/AppTests.xctest"],
            IsUITestBundle: false,
            TestingEnvironmentVariables: {
              __XCODE_BUILT_PRODUCTS_DIR_PATHS: "__TESTROOT__/Debug-iphonesimulator",
              LOG: `${root}/x`,
              DYLD_INSERT_LIBRARIES: "/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime-v24.2.8117.0.lOV3OJ/Library/libMainThreadChecker.dylib",
            },
          },
          {
            BlueprintName: "AppUITests",
            TestBundlePath: "__TESTHOST__/PlugIns/AppUITests.xctest",
            TestHostPath: "__TESTROOT__/Debug-iphonesimulator/AppUITests-Runner.app",
            UITargetAppPath: "__TESTROOT__/Debug-iphonesimulator/App.app",
            DependentProductPaths: [
              "__TESTROOT__/Debug-iphonesimulator/App.app",
              "__TESTROOT__/Debug-iphonesimulator/AppUITests-Runner.app",
              "__TESTROOT__/Debug-iphonesimulator/AppUITests-Runner.app/PlugIns/AppUITests.xctest",
            ],
            IsUITestBundle: true,
          },
        ],
      },
    ],
  };
  return { dd, root, file, xctestrun, xctestrunFile: join(root, "App_iphonesimulator27.2-arm64.xctestrun") };
};

const inputs: KeyInputs = {
  xcode: "Xcode 27.2 Build version 27B52",
  destination: { description: "iOS 27.2 (24A1), iPhone 17", key: "simulator:iOS-27-2:24A1:iPhone-17" },
  env: {},
  extra: "",
};

const keyedTargets = (p: ReturnType<typeof products>, i: KeyInputs = inputs) =>
  onDisk(Effect.forEach(testTargets(p.xctestrun, p.xctestrunFile, p.dd), (t) => keyOf(t, i, p.root)));

const keys = async (p: ReturnType<typeof products>, i: KeyInputs = inputs) =>
  Object.fromEntries((await keyedTargets(p, i)).map((t) => [t.name, t.key]));

// Products and their keyed targets, for the plan tests.
const keyedFixture = async () => {
  const p = products();
  return { p, targets: await keyedTargets(p) };
};
const planFixture = await keyedFixture();
const recordsFixture = await keyedFixture();

const found = (key: string, target: string): TestResult => ({ key, target, runId: "77", runAttempt: 1, sha: "abcdef1234", ref: "refs/heads/main", at: 1, tests: 40, durationMs: 600_000 });

describe("test-result cache keys", () => {
  it("reads both targets, with every product each one loads", () => {
    const p = products();
    const targets = testTargets(p.xctestrun, p.xctestrunFile, p.dd);
    expect(targets.map((t) => [t.name, t.bundle, t.ui])).toEqual([
      ["AppTests", "AppTests", false],
      ["AppUITests", "AppUITests", true],
    ]);
    expect(targets[1]!.products.map((x) => x.slice(p.root.length + 1))).toEqual([
      "Debug-iphonesimulator/App.app",
      "Debug-iphonesimulator/AppUITests-Runner.app",
      "Debug-iphonesimulator/AppUITests-Runner.app/PlugIns/AppUITests.xctest",
    ]);
    expect(JSON.stringify(targets[0]!.settings)).not.toContain(p.root);
    expect(JSON.stringify(targets[0]!.settings)).toContain("SimulatorRuntime-v24.2.8117.0/Library");
  });

  it("change a target's key only when what it loads, the destination, Xcode or the test environment changes", async () => {
    const p = products();
    const before = await keys(p);
    expect(await keys(p)).toEqual(before);
    p.file("App.app/PlugIns/AppTests.xctest/AppTests", "unit tests v2");
    const unitChanged = await keys(p);
    expect(unitChanged.AppTests).not.toBe(before.AppTests);
    expect(unitChanged.AppUITests).toBe(before.AppUITests);
    p.file("App.app/App", "app v2");
    const appChanged = await keys(p);
    expect(appChanged.AppTests).not.toBe(unitChanged.AppTests);
    expect(appChanged.AppUITests).not.toBe(unitChanged.AppUITests);
    expect((await keys(p, { ...inputs, destination: { description: "", key: "simulator:iOS-27-1:23F1:iPhone-17" } })).AppTests).not.toBe(appChanged.AppTests);
    expect((await keys(p, { ...inputs, xcode: "Xcode 27.3 Build version 27C1" })).AppTests).not.toBe(appChanged.AppTests);
    expect((await keys(p, { ...inputs, env: { TEST_RUNNER_FLAG: "1" } })).AppTests).not.toBe(appChanged.AppTests);
  });
});

describe("test-result cache plan", () => {
  const { targets } = planFixture;
  const [unit, ui] = [targets[0]!, targets[1]!];

  it("reads -only-testing and -skip-testing in both spellings", () => {
    expect(parseArgs("-skip-testing:AppUITests -only-testing AppTests/CartTests -retry-tests-on-failure")).toEqual({
      only: ["AppTests/CartTests"],
      skip: ["AppUITests"],
      rest: ["-retry-tests-on-failure"],
    });
    const n = parseArgs("-only-testing:AppTests/CartTests -only-testing:Other");
    expect([scopeOf(n, "AppTests"), scopeOf(n, "Other"), scopeOf(n, "AppUITests")]).toEqual(["partial", "whole", "none"]);
  });

  it("skips the targets that passed before and runs the rest", () => {
    const pl = plan(targets, "", [found(ui.key, "AppUITests")], null, 5);
    expect(pl.tests).toBe("some");
    expect(pl.args).toEqual(["-skip-testing:AppUITests"]);
    expect(pl.targets.map((t) => [t.target, t.scope, t.reused?.runId ?? null])).toEqual([
      ["AppTests", "whole", null],
      ["AppUITests", "whole", "77"],
    ]);
    const md = markdown(pl, "acme/app");
    expect(md).toContain("1 of 2 test targets reused");
    expect(md).toContain("| AppUITests | reused from run [77](https://github.com/acme/app/actions/runs/77) (commit abcdef1): 40 tests, 600 s |");
  });

  it("runs nothing when every target passed before, and nothing is left of a selection", () => {
    expect(plan(targets, "", [found(unit.key, "AppTests"), found(ui.key, "AppUITests")], null).tests).toBe("none");
    const selected = plan(targets, "-only-testing:AppTests/CartTests", [found(unit.key, "AppTests")], null);
    expect([selected.tests, selected.args]).toEqual(["none", ["-skip-testing:AppTests"]]);
  });

  it("keeps a selection's narrowing, which is never recorded, and the workflow's own skips", () => {
    const pl = plan(targets, "-skip-testing:AppUITests -only-testing:AppTests/CartTests", [], null);
    expect(pl.targets.map((t) => [t.target, t.scope])).toEqual([["AppTests", "partial"]]);
    expect(pl.args).toEqual(["-only-testing:AppTests/CartTests", "-skip-testing:AppUITests"]);
    expect(pl.tests).toBe("some");
    expect(plan(targets, "", [], null).tests).toBe("all");
  });

  it("records a target the workflow's own skip list narrows, under a key of its own", () => {
    const skips = "-skip-testing:AppTests/FlakyTests -skip-testing:AppUITests";
    const keyed = withFixedNarrowing(targets, skips);
    expect(keyed[0]!.key).not.toBe(unit.key);
    expect(keyed[1]!.key).toBe(ui.key);
    expect(withFixedNarrowing(targets, "-skip-testing:AppUITests -skip-testing:AppTests/FlakyTests")[0]!.key).toBe(keyed[0]!.key);
    expect(withFixedNarrowing(targets, "-skip-testing:AppTests/OtherTests")[0]!.key).not.toBe(keyed[0]!.key);
    const first = plan(keyed, "", [], null, 5, skips);
    expect(first.targets.map((t) => [t.target, t.scope])).toEqual([["AppTests", "whole"]]);
    expect([first.tests, first.args]).toEqual(["some", ["-skip-testing:AppTests/FlakyTests", "-skip-testing:AppUITests"]]);
    const again = plan(keyed, "", [found(keyed[0]!.key, "AppTests")], null, 5, skips);
    expect([again.tests, again.args]).toEqual(["none", ["-skip-testing:AppUITests", "-skip-testing:AppTests"]]);
    const selected = plan(keyed, "-only-testing:AppTests/CartTests", [], null, 5, skips);
    expect(selected.targets.map((t) => t.scope)).toEqual(["partial"]);
  });

  it("looks nothing up when it is off or a commit asks for every test", () => {
    const pl = plan(targets, "", [found(ui.key, "AppUITests")], "cache-tests is false");
    expect([pl.tests, pl.targets.every((t) => t.reused === null)]).toEqual(["all", true]);
    expect(forcedOff({ head_commit: { message: "fix: flaky clock\n\n[warmbuild full tests]" } })).toMatch(/full tests/);
    expect(forcedOff({ pull_request: { title: "Refactor [Warmbuild Full Tests]", body: null } })).toMatch(/full tests/);
    expect(forcedOff({ head_commit: { message: "fix: nothing" } })).toBeNull();
  });
});

const xcresult = (bundles: Array<{ name: string; cases: Array<{ name: string; result: string; repetitions?: Array<string> }> }>) =>
  summarizeTests({
    summary: { title: "Test", startTime: 100, finishTime: 200, passedTests: 0, failedTests: 0, skippedTests: 0 },
    tests: {
      testNodes: [
        {
          nodeType: "Test Plan",
          name: "App",
          children: bundles.map((b) => ({
            nodeType: "Unit test bundle",
            name: b.name,
            children: [
              {
                nodeType: "Test Suite",
                name: "Suite",
                children: b.cases.map((c) => ({
                  nodeType: "Test Case",
                  name: c.name,
                  nodeIdentifier: `Suite/${c.name}`,
                  result: c.result,
                  durationInSeconds: 2,
                  children: (c.repetitions ?? []).map((r) => ({ nodeType: "Repetition", result: r, durationInSeconds: 1 })),
                })),
              },
            ],
          })),
        },
      ],
    },
  });

describe("test-result cache records", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-plan-"));
  const { targets } = recordsFixture;
  const write = (pl: ReturnType<typeof plan>) => {
    const f = join(dir, `plan-${Math.random()}.json`);
    writeFileSync(f, JSON.stringify(pl));
    return f;
  };

  it.effect("records a target that ran whole and passed, never a failed, flaky or missing one", () =>
    Effect.gen(function* () {
      const pl = plan(targets, "", [], null, 50_000);
      const run: TestRun = xcresult([
        { name: "AppTests", cases: [{ name: "testA()", result: "Passed" }, { name: "testB()", result: "Skipped" }] },
        { name: "AppUITests", cases: [{ name: "testLogin()", result: "Passed", repetitions: ["Failed", "Passed"] }] },
      ]);
      const tc = (yield* inReport(testCacheOf(write(pl), [run])))!;
      expect(tc.targets.map((t) => [t.target, t.status, t.tests])).toEqual([
        ["AppTests", "passed", 2],
        ["AppUITests", "failed", 1],
      ]);
      expect((yield* inReport(testCacheOf(write(plan(targets, "", [], null, 500_000)), [run])))!.targets.map((t) => t.status)).toEqual(["unread", "unread"]);
      const failed = xcresult([{ name: "AppTests", cases: [{ name: "testA()", result: "Failed" }] }]);
      expect((yield* inReport(testCacheOf(write(pl), [run, failed])))!.targets[0]!.status).toBe("failed");
    }),
  );

  it.effect("reports a reused target with the run it came from, and a partial one as partial", () =>
    Effect.gen(function* () {
      const reusedPlan = plan(targets, "-only-testing:AppTests/Suite", [found(targets[1]!.key, "AppUITests")], null, 50_000);
      const run = xcresult([{ name: "AppTests", cases: [{ name: "testA()", result: "Passed" }] }]);
      const tc = (yield* inReport(testCacheOf(write(reusedPlan), [run])))!;
      expect(tc.targets.map((t) => [t.target, t.status])).toEqual([["AppTests", "partial"]]);
      const all = plan(targets, "", [found(targets[1]!.key, "AppUITests")], null, 50_000);
      const reused = (yield* inReport(testCacheOf(write(all), [run])))!.targets[1]!;
      expect(reused).toMatchObject({ status: "reused", tests: 40, durationMs: 600_000, from: { runId: "77", sha: "abcdef1234" } });
      expect((yield* inReport(testCacheOf(undefined, [run])))).toBeNull();
    }),
  );
});

describe("tool outputs that differ between clean builds", () => {
  it("App Intents metadata: the same sets in another order hash the same", async () => {
    const a = Buffer.from(JSON.stringify({ actions: { Set: { types: [{ primitive: 1 }, { array: 2 }] } } }));
    const b = Buffer.from(JSON.stringify({ actions: { Set: { types: [{ array: 2 }, { primitive: 1 }] } } }));
    const c = Buffer.from(JSON.stringify({ actions: { Set: { types: [{ array: 3 }, { primitive: 1 }] } } }));
    const path = "App.app/Metadata.appintents/extract.actionsdata";
    const content = (data: Buffer) => onDisk(contentOf(path, data));
    expect((await content(a)).equals(await content(b))).toBe(true);
    expect((await content(a)).equals(await content(c))).toBe(false);
  });

  it("a Metal library with debug info: keyed by its strings and sources, not the toolchain's mount", async () => {
    const ws = mkdtempSync(join(tmpdir(), "wb-ws-"));
    mkdirSync(join(ws, "App"), { recursive: true });
    writeFileSync(join(ws, "App", "Splats.metal"), "kernel void splats() {}");
    const lib = (mount: string, noise: string) =>
      Buffer.from(
        `MTLB\0\0NAME\0splats\0HASH \0${noise.repeat(32).slice(0, 32)}\0${ws}/App/Splats.metal\0` +
          `/private/var/run/com.apple.security.cryptexd/mnt/com.apple.MobileAsset.MetalToolchain-v27.2.47.0.${mount}/Metal.xctoolchain/usr/metal\0` +
          `BZh91AY&SY${noise.repeat(40)}ENDT`,
        "latin1",
      );
    const metal = (data: Buffer) => onDisk(contentOf("App.app/default.metallib", data, ws));
    const a = await metal(lib("OrqnTH", "x"));
    expect(a.equals(await metal(lib("3XudXv", "y")))).toBe(true);
    writeFileSync(join(ws, "App", "Splats.metal"), "kernel void splats() { /* v2 */ }");
    expect(a.equals(await metal(lib("OrqnTH", "x")))).toBe(false);
    const release = Buffer.from("MTLB\0\0NAME\0splats\0bitcode", "latin1");
    expect((await metal(release)).equals(release)).toBe(true);
  });
});

describe("the test-result cache plan file", () => {
  it("decodes the plan it writes", () => {
    const written = plan(planFixture.targets, "", [found(planFixture.targets[1]!.key, "AppUITests")], null, 5);
    const decoded = Schema.decodeUnknownSync(Plan)(JSON.parse(JSON.stringify(written)));
    expect(decoded).toEqual(written);
    expect(() => Schema.decodeUnknownSync(Plan)({ ...written, tests: "maybe" })).toThrow();
  });
});

describe("test destinations", () => {
  const runtimes = [
    { identifier: "iOS-26-0", version: "26.0" },
    { identifier: "iOS-27-2", version: "27.2" },
  ];
  const runtimeOf = (id: string) => runtimes.find((runtime) => runtime.identifier === id);
  const device = (runtime: string, udid: string, name = "iPhone 17") => ({ runtime, device: { udid, name } });
  const devices = [device("iOS-26-0", "OLD"), device("iOS-27-2", "NEW"), device("iOS-27-2", "PAD", "iPad")];

  it("reads xcodebuild's key=value list, trimming each part", () => {
    expect(parseDestination("platform=iOS Simulator, name=iPhone 17 ,OS=latest,")).toEqual({
      platform: "iOS Simulator",
      name: "iPhone 17",
      OS: "latest",
    });
  });

  it("matches by id first, else the newest runtime's device of that name and OS", () => {
    const match = (destination: string) => matchDevice(parseDestination(destination), devices, runtimeOf)?.device.udid;
    expect(match("id=OLD,name=iPad")).toBe("OLD");
    expect(match("name=iPhone 17")).toBe("NEW");
    expect(match("name=iPhone 17,OS=latest")).toBe("NEW");
    expect(match("name=iPhone 17,OS=26.0")).toBe("OLD");
    expect(match("name=iPhone 17,OS=25.0")).toBeUndefined();
    expect(match("platform=iOS Simulator")).toBeUndefined();
  });
});
