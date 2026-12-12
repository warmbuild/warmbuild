import { crashGroups, crashSignature, earlierOccurrence, headlineFrame } from "@warmbuild/api/Crashes";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectCrashes } from "@warmbuild/crash/collect";
import { crashText } from "@warmbuild/crash/crash-text";
import { crashedTests } from "@warmbuild/crash/crashed-tests";
import { parseIps, scrub } from "@warmbuild/crash/ips";
import { machOUuids } from "@warmbuild/crash/mach-o";
import { crashMarkdown } from "@warmbuild/crash/markdown";
import { crashLog, crashSummary, dashboardOf } from "@warmbuild/crash/summary";
import { collect } from "../src/report.ts";
import { fit } from "../src/report-fit.ts";
import { inReport } from "./report-harness.ts";

// crash-app-sigabrt.ips and crash-runner-sigtrap.ips: the two crash reports in billet's run
// 43266519149 (a UI test on a 3-CPU macOS runner), trimmed to the crashing thread and one more. The
// app is a Debug build, so the report names its frames but has no line numbers.
const fixtures = join(import.meta.dirname, "fixtures");
const APP = join(fixtures, "crash-app-sigabrt.ips");
const RUNNER = join(fixtures, "crash-runner-sigtrap.ips");
const DEBUG_DYLIB_UUID = "eda577c4-0f07-3707-baf7-08b71deeff7d";
const TEST = "RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack()";

const testNodes = [
  {
    nodeType: "UI test bundle",
    name: "OurioUITests",
    children: [
      {
        nodeType: "Test Suite",
        name: "RearrangeRoomTests",
        children: [
          {
            nodeType: "Test Case",
            nodeIdentifier: TEST,
            name: "testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack()",
            result: "Failed",
            children: [
              { nodeType: "Failure Message", name: "RearrangeRoomTests.swift:92: Failed to get matching snapshot: Lost connection to the application (pid 44299)." },
              { nodeType: "Failure Message", name: "com.ourio.app crashed" },
            ],
          },
          { nodeType: "Test Case", nodeIdentifier: "RearrangeRoomTests/testOpens()", name: "testOpens()", result: "Passed" },
        ],
      },
    ],
  },
];

// A Mach-O header with one LC_UUID load command.
const machO = (uuid: string) => {
  const b = Buffer.alloc(32 + 24);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(0x0100000c, 4);
  b.writeUInt32LE(1, 16);
  b.writeUInt32LE(24, 20);
  b.writeUInt32LE(0x1b, 32);
  b.writeUInt32LE(24, 36);
  Buffer.from(uuid.replace(/-/g, ""), "hex").copy(b, 40);
  return b;
};

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-crash-"));
  const products = join(dir, "dd/Build/Products");
  mkdirSync(join(products, "Debug-iphonesimulator/Billet.app"), { recursive: true });
  writeFileSync(join(products, "Debug-iphonesimulator/Billet.app/Billet.debug.dylib"), machO(DEBUG_DYLIB_UUID));
  const calls: Array<ReadonlyArray<string>> = [];
  // xcresulttool exports the test's attachments as billet's bundle has them; atos answers with lines.
  const xcrun = (args: ReadonlyArray<string>) => {
    calls.push(args);
    if (args[0] === "xcresulttool" && args[1] === "export") {
      const out = args[args.indexOf("--output-path") + 1]!;
      copyFileSync(APP, join(out, "a1.ips"));
      copyFileSync(RUNNER, join(out, "a2.ips"));
      writeFileSync(join(out, "a3.mp4"), "");
      writeFileSync(
        join(out, "manifest.json"),
        JSON.stringify([
          {
            testIdentifier: TEST,
            attachments: [
              { exportedFileName: "a3.mp4", suggestedHumanReadableName: "kXCTAttachmentScreenRecording_0.mp4" },
              { exportedFileName: "a1.ips", suggestedHumanReadableName: "Billet-2026-11-12-175102.ips" },
              { exportedFileName: "a2.ips", suggestedHumanReadableName: "OurioUITests-Runner-2026-11-12-175123.ips" },
            ],
          },
        ]),
      );
      return "";
    }
    if (args[0] === "atos") {
      const base = Number(args[args.indexOf("-l") + 1]);
      return args
        .slice(args.indexOf("-l") + 2)
        .map((a) => (Number(a) - base === 6450380 ? "static OurioApp.$main() (in Billet.debug.dylib) (OurioApp.swift:14)" : "__debug_main_executable_dylib_entry_point (in Billet.debug.dylib) (OurioApp.swift:13)"))
        .join("\n");
    }
    return undefined;
  };
  return { dir, products, calls, xcrun, empty: join(dir, "DiagnosticReports") };
};

describe("crash reports", () => {
  it("reads the report's exception, reason, crashing thread and frames", () => {
    const ips = parseIps(readFileSync(APP, "utf8"))!;
    expect(ips.body.procName).toBe("Billet");
    expect(parseIps('{"bug_type":"288"}\n{"threads":[]}')).toBeNull();
    const text = crashText(ips, new Map(), "OurioUITests/RearrangeRoomTests/testAFine");
    expect(text).toContain("Exception Type:      EXC_CRASH (SIGABRT)");
    expect(text).toContain("Thread 0 Crashed:");
    expect(text).toContain("re::ecs2::SkeletalPoseBufferComponent::update(re::RenderManager const&, unsigned long long, bool)");
    expect(text).not.toMatch(/\/Users\/|CoreSimulator\/Devices/);
  });

  it.effect("finds the crash of a failed test in its result bundle, symbolicates the job's frames and ties it to the test", () =>
    Effect.gen(function* () {
      const s = setup();
      const r = yield* inReport(collectCrashes({ since: 0, bundles: [{ path: "/runner/app-tests.xcresult", tests: { testNodes } }], products: [s.products], tmp: join(s.dir, "tmp"), diagnosticReports: [s.empty] }), { xcrun: s.xcrun });
      expect(r.problems).toEqual([]);
      expect(r.crashes.map((c) => c.process)).toEqual(["Billet", "OurioUITests-Runner"]);
      const [app, runner] = r.crashes;
      expect(app!.test).toBe("OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack");
      expect(app!.exception).toBe("EXC_CRASH (SIGABRT)");
      expect(app!.reason).toBe("METAL Connection to SimMetalHost (version=L10/R10, profile=6) XPC service was lost: XPC_ERROR_CONNECTION_INTERRUPTED");
      expect(app!.thread).toBe("com.apple.main-thread");
      expect(app!.bundleId).toBe("com.ourio.app");
      expect(app!.source).toBe("result bundle");
      expect(app!.frames.map((f) => f.symbol).slice(3, 7)).toEqual([
        "MTLSimulator_encountered_XPC_error(char const*, int)",
        "sendXPCMessageWithReplySync(NSObject<OS_xpc_object>*, NSObject<OS_xpc_object>*)",
        "-[MTLSimDevice newBufferWithLength:options:pointer:copyBytes:deallocator:]",
        "re::ecs2::SkeletalPoseBufferComponent::update(re::RenderManager const&, unsigned long long, bool)",
      ]);
      expect(headlineFrame(app!.frames)?.module).toBe("MTLSimDriver");
      // The app's own frames (deep in the stack here) got lines from atos.
      expect(app!.symbolication.status).toBe("full");
      expect(app!.text).toContain("static OurioApp.$main() (OurioApp.swift:14)");
      expect(app!.at).toBe(Date.parse("2026-11-12T17:50:15.007Z"));
      expect(runner!.exception).toBe("EXC_BREAKPOINT (SIGTRAP)");
      expect(runner!.frames[0]!.symbol).toBe("closure #2 in XCTCrashLogTracker.waitForPendingCrashlogs()");
      expect(runner!.frames[0]!.own).toBe(false);
      // One export for the one crashed test; atos once for the one own image with frames.
      expect(s.calls.map((c) => c[0])).toEqual(["xcresulttool", "atos"]);
      expect(s.calls[1]).toContain(join(s.products, "Debug-iphonesimulator/Billet.app/Billet.debug.dylib"));
    }),
  );

  it.effect("does nothing on a green run: no export, no atos", () =>
    Effect.gen(function* () {
      const s = setup();
      const passed = JSON.parse(JSON.stringify(testNodes).replace('"Failed"', '"Passed"').replace("com.ourio.app crashed", "ok"));
      const r = yield* inReport(collectCrashes({ since: 0, bundles: [{ path: "/b.xcresult", tests: { testNodes: passed } }], products: [s.products], tmp: join(s.dir, "tmp"), diagnosticReports: [s.empty] }), { xcrun: s.xcrun });
      expect(r.crashes).toEqual([]);
      expect(s.calls).toEqual([]);
    }),
  );

  it.effect("takes new reports from DiagnosticReports and ties them to the test whose failure names the app", () =>
    Effect.gen(function* () {
      const s = setup();
      mkdirSync(s.empty);
      copyFileSync(APP, join(s.empty, "Billet-2026-11-12-175102.ips"));
      copyFileSync(RUNNER, join(s.empty, "old.ips"));
      utimesSync(join(s.empty, "old.ips"), new Date(1000), new Date(1000));
      const failingXcresult = (args: ReadonlyArray<string>) => (args[0] === "atos" ? s.xcrun(args) : undefined);
      const r = yield* inReport(collectCrashes({ since: 10_000, bundles: [{ path: "/b.xcresult", tests: { testNodes } }], products: [s.products], tmp: join(s.dir, "tmp"), diagnosticReports: [s.empty] }), { xcrun: failingXcresult });
      expect(r.crashes.map((c) => [c.process, c.source, c.test])).toEqual([["Billet", "DiagnosticReports", "OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack"]]);
      expect(r.crashes[0]!.symbolication.status).toBe("full");
      expect(r.problems[0]).toMatch(/could not export/);
    }),
  );

  it("lists failed tests that crashed", () => {
    expect(crashedTests(testNodes).map((t) => t.id)).toEqual(["OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack"]);
  });

  it.effect("reads Mach-O UUIDs, thin and universal", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "wb-macho-"));
      writeFileSync(join(dir, "thin"), machO(DEBUG_DYLIB_UUID));
      const slice = machO("11111111-2222-3333-4444-555555555555");
      const fat = Buffer.alloc(4096 + slice.length);
      fat.writeUInt32BE(0xcafebabe, 0);
      fat.writeUInt32BE(1, 4);
      fat.writeUInt32BE(0x0100000c, 8);
      fat.writeUInt32BE(4096, 16);
      fat.writeUInt32BE(slice.length, 20);
      slice.copy(fat, 4096);
      writeFileSync(join(dir, "fat"), fat);
      expect(yield* inReport(machOUuids(join(dir, "thin")))).toEqual([{ arch: "arm64", uuid: DEBUG_DYLIB_UUID }]);
      expect(yield* inReport(machOUuids(join(dir, "fat")))).toEqual([{ arch: "arm64", uuid: "11111111-2222-3333-4444-555555555555" }]);
      expect(yield* inReport(machOUuids(join(dir, "missing")))).toEqual([]);
    }),
  );

  it("cuts directories, ids and addresses out of text that leaves the runner", () => {
    expect(scrub("Fatal error: Index out of range at /Users/runner/work/app/Sources/Feed.swift:42 for jane@example.com")).toBe(
      "Fatal error: Index out of range at Feed.swift:42 for …@…",
    );
    expect(scrub("device 78484D58-96B7-4737-B11F-F84B21261A22 key AAAAAAAA1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA XPC_ERROR_CONNECTION_INTERRUPTED")).toBe(
      "device … key … XPC_ERROR_CONNECTION_INTERRUPTED",
    );
  });
});

const groupSetup = setup();
// The crashes of one job, for every test below.
const groupCrashes = await Effect.runPromise(
  inReport(collectCrashes({ since: 0, bundles: [{ path: "/b.xcresult", tests: { testNodes } }], products: [groupSetup.products], tmp: join(groupSetup.dir, "tmp"), diagnosticReports: [groupSetup.empty] }), { xcrun: groupSetup.xcrun }),
);

describe("crash groups", () => {
  const crashes = groupCrashes.crashes;
  const job = (runId: string, ref: string, pr: number | null) => ({ runId, runAttempt: 1, ref, pr, sha: "abc" });

  it("gives the same crash in another build the same signature: offsets, lines and closure numbers do not count", () => {
    const app = crashes[0]!;
    const moved = app.frames.map((f) => ({ ...f, symbol: f.symbol.replace(/closure #\d+/, "closure #7"), line: f.line === null ? null : f.line + 3 }));
    expect(crashSignature(app.exception, moved)).toBe(app.signature);
    expect(crashSignature("EXC_BAD_ACCESS (SIGSEGV)", app.frames)).not.toBe(app.signature);
  });

  it("groups crashes across jobs, newest first, and finds the run on main before this one", () => {
    const rows = [
      { id: 30, createdAt: 3, report: { job: job("300", "refs/pull/7/merge", 7), crashes } },
      { id: 20, createdAt: 2, report: { job: job("200", "refs/heads/main", null), crashes: [crashes[0]!] } },
      { id: 10, createdAt: 1, report: { job: job("100", "refs/heads/main", null), crashes: [crashes[0]!] } },
    ];
    const groups = crashGroups(rows);
    expect(groups.map((g) => [g.process, g.jobs, g.onPullRequests])).toEqual([
      ["Billet", 3, 1],
      ["OurioUITests-Runner", 1, 1],
    ]);
    expect(earlierOccurrence(groups[0]!, 30)?.runId).toBe("200");
    expect(earlierOccurrence(groups[1]!, 30)).toBeUndefined();
  });

  it("writes the job summary under the failing test, with the earlier run and a link to the full report", () => {
    const md = crashMarkdown(crashes, {
      repository: "o/billet",
      link: (i) => `https://warmbuild.example/app/#/crash/${i}`,
      earlier: (c) => (c.process === "Billet" ? { runId: "200", runAttempt: 1, ref: "refs/heads/main", pr: null, sha: "abc", at: 0, reportId: 20, index: 0, test: null } : undefined),
    });
    expect(md).toContain("#### Crashes");
    expect(md).toContain("`OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack`");
    expect(md).toContain("**Billet** (com.ourio.app) crashed: EXC_CRASH (SIGABRT)");
    expect(md).toContain("MTLSimDriver`-[MTLSimDevice newBufferWithLength:options:pointer:copyBytes:deallocator:]");
    expect(md).toContain("Same crash as [run 200](https://github.com/o/billet/actions/runs/200) on main.");
    expect(md).toContain("[Full symbolicated report](https://warmbuild.example/app/#/crash/0)");
    expect(md).not.toMatch(/\/Users\//);
  });

  it("after the upload, finds this job's report and the earlier run, and links the dashboard of the same stage", () => {
    const job = { workflow: "iOS", job: "app", runId: "300", runAttempt: 1, sha: "abc", ref: "refs/heads/main", event: "push", pr: null, runner: "", xcode: "" };
    const report = { version: 1, job, startedAt: 0, finishedAt: 1, cache: null, builds: [], tests: [], catalogs: [], cars: [], problems: [], crashes } as const;
    const row = (id: number, runId: string) => ({ id, runId, runAttempt: 1, job: "app" });
    const groups = crashGroups([
      { id: 31, createdAt: 3, report: { job: { ...job, runId: "300" }, crashes } },
      { id: 20, createdAt: 2, report: { job: { ...job, runId: "200" }, crashes: [crashes[0]!] } },
    ]);
    const insights = { repository: "o/billet", jobs: [row(31, "300"), row(20, "200")], split: {}, findings: [], latest: null, selection: null, crashes: groups } as never;
    const md = crashSummary(report as never, "o/billet", { insights, tenantId: "t1", cacheUrl: "https://cache-dev.example.com" });
    expect(md).toContain("Same crash as [run 200](https://github.com/o/billet/actions/runs/200) on main.");
    expect(md).toContain("[Full symbolicated report](https://dev.example.com/app/#/t/t1/ci/o/billet/crash/31/0)");
    // Without the upload: the crash, no history, no link.
    const offline = crashSummary(report as never, "o/billet", undefined);
    expect(offline).toContain("crashed: EXC_CRASH (SIGABRT)");
    expect(offline).not.toMatch(/Same crash|Full symbolicated/);
    expect(dashboardOf("https://cache.example.com")).toBe("https://example.com");
    expect(dashboardOf("http://localhost:8787")).toBeUndefined();
    expect(crashLog(report as never, true)[0]).toBe("::group::Warmbuild: Billet crashed (EXC_CRASH (SIGABRT)) in OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack");
  });
});

describe("the CI report", () => {
  // A UI test run whose app crashed: the result bundle in DerivedData, the app in Build/Products.
  const job = () => {
    const s = setup();
    const dd = join(s.dir, "dd");
    mkdirSync(join(dd, "Logs/Test/Test-Billet.xcresult"), { recursive: true });
    const summary = { title: "Test - Billet", startTime: 1, finishTime: 2, passedTests: 1, failedTests: 1, skippedTests: 0, totalTestCount: 2 };
    const xcrun = (args: ReadonlyArray<string>) => {
      if (args[0] === "xcresulttool" && args[1] === "get") {
        const what = args.slice(2, 4).join(" ");
        if (what === "test-results summary") return JSON.stringify(summary);
        if (what === "test-results tests") return JSON.stringify({ testNodes });
        return undefined;
      }
      return s.xcrun(args);
    };
    const run = () => inReport(collect({ since: Date.now() - 60_000, workspace: s.dir, roots: [s.dir], diagnosticReports: [s.empty] }), { xcrun });
    return { ...s, run };
  };

  it.effect("carries the job's crashes, symbolicated, and fits them into the upload limit text first", () =>
    Effect.gen(function* () {
      const j = job();
      const r = yield* j.run();
      expect(r.crashes?.map((c) => [c.process, c.test, c.symbolication.status])).toEqual([
        ["Billet", "OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack", "full"],
        // The runner's own frames keep the names in the report: its binary is not in these products.
        ["OurioUITests-Runner", "OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack", "names"],
      ]);
      expect(r.problems).toEqual([]);
      const big = { ...r, crashes: Array.from({ length: 10 }, () => ({ ...r.crashes![0]!, text: "x".repeat(40_000) })) };
      const fitted = fit(big);
      expect(fitted.crashes!.filter((c) => c.text)).toHaveLength(2);
      expect(fitted.crashes).toHaveLength(10);
    }),
  );

  it.effect("has no crashes field and runs no crash tools when nothing crashed", () =>
    Effect.gen(function* () {
      const j = job();
      const passing = JSON.parse(JSON.stringify(testNodes).replace('"Failed"', '"Passed"').replace("com.ourio.app crashed", "ok"));
      testNodes.splice(0, 1, ...passing);
      try {
        const r = yield* j.run();
        expect(r.crashes).toBeUndefined();
        expect(j.calls.filter((c) => c[0] === "atos" || c[0] === "dsymutil" || c[1] === "export")).toEqual([]);
      } finally {
        testNodes.splice(0, 1, ...JSON.parse(JSON.stringify(passing).replace('"Passed"', '"Failed"').replace('"ok"', '"com.ourio.app crashed"')));
      }
    }),
  );
});
