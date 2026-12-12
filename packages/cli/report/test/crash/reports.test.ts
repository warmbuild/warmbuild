import { headlineFrame } from "@warmbuild/api/ci-report/crashes";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectCrashes } from "@warmbuild/crash/collect";
import { crashedTests } from "@warmbuild/crash/crashed-tests";
import { crashText } from "@warmbuild/crash/crash-text";
import { parseIps, scrub } from "@warmbuild/crash/ips";
import { machOUuids } from "@warmbuild/crash/mach-o";
import {
  APP,
  DEBUG_DYLIB_UUID,
  machO,
  passingTestNodes,
  RUNNER,
  setup,
  testNodes,
} from "./fixtures.ts";
import { inReport } from "../report-harness.ts";

const FAT_SLICE_OFFSET = 4096;

const universalBinary = (slice: Buffer) => {
  const fat = Buffer.alloc(FAT_SLICE_OFFSET + slice.length);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(1, 4);
  fat.writeUInt32BE(0x0100000c, 8);
  fat.writeUInt32BE(FAT_SLICE_OFFSET, 16);
  fat.writeUInt32BE(slice.length, 20);
  slice.copy(fat, FAT_SLICE_OFFSET);
  return fat;
};

describe("crash reports", () => {
  it("reads the report's exception, reason, crashing thread and frames", () => {
    const ips = parseIps(readFileSync(APP, "utf8"))!;
    expect(ips.body.procName).toBe("Billet");
    expect(parseIps('{"bug_type":"288"}\n{"threads":[]}')).toBeNull();
    const text = crashText(ips, new Map(), "OurioUITests/RearrangeRoomTests/testAFine");
    expect(text).toContain("Exception Type:      EXC_CRASH (SIGABRT)");
    expect(text).toContain("Thread 0 Crashed:");
    expect(text).toContain(
      "re::ecs2::SkeletalPoseBufferComponent::update(re::RenderManager const&, unsigned long long, bool)",
    );
    expect(text).not.toMatch(/\/Users\/|CoreSimulator\/Devices/);
  });

  it.effect(
    "finds the crash of a failed test in its result bundle, symbolicates the job's frames and ties it to the test",
    () =>
      Effect.gen(function* () {
        const s = setup();
        const r = yield* inReport(
          collectCrashes({
            since: 0,
            bundles: [{ path: "/runner/app-tests.xcresult", tests: { testNodes } }],
            products: [s.products],
            tmp: join(s.dir, "tmp"),
            diagnosticReports: [s.empty],
          }),
          { xcrun: s.xcrun },
        );
        expect(r.problems).toEqual([]);
        expect(r.crashes.map((c) => c.process)).toEqual(["Billet", "OurioUITests-Runner"]);
        const [app, runner] = r.crashes;
        expect(app!.test).toBe(
          "OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack",
        );
        expect(app!.exception).toBe("EXC_CRASH (SIGABRT)");
        expect(app!.reason).toBe(
          "METAL Connection to SimMetalHost (version=L10/R10, profile=6) XPC service was lost: XPC_ERROR_CONNECTION_INTERRUPTED",
        );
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
        expect(app!.symbolication.status).toBe("full");
        expect(app!.text).toContain("static OurioApp.$main() (OurioApp.swift:14)");
        expect(app!.at).toBe(Date.parse("2026-11-12T17:50:15.007Z"));
        expect(runner!.exception).toBe("EXC_BREAKPOINT (SIGTRAP)");
        expect(runner!.frames[0]!.symbol).toBe(
          "closure #2 in XCTCrashLogTracker.waitForPendingCrashlogs()",
        );
        expect(runner!.frames[0]!.own).toBe(false);
        expect(s.calls.map((c) => c[0])).toEqual(["xcresulttool", "atos"]);
        expect(s.calls[1]).toContain(
          join(s.products, "Debug-iphonesimulator/Billet.app/Billet.debug.dylib"),
        );
      }),
  );

  it.effect("does nothing on a green run: no export, no atos", () =>
    Effect.gen(function* () {
      const s = setup();
      const passed = passingTestNodes();
      const r = yield* inReport(
        collectCrashes({
          since: 0,
          bundles: [{ path: "/b.xcresult", tests: { testNodes: passed } }],
          products: [s.products],
          tmp: join(s.dir, "tmp"),
          diagnosticReports: [s.empty],
        }),
        { xcrun: s.xcrun },
      );
      expect(r.crashes).toEqual([]);
      expect(s.calls).toEqual([]);
    }),
  );

  it.effect(
    "takes new reports from DiagnosticReports and ties them to the test whose failure names the app",
    () =>
      Effect.gen(function* () {
        const s = setup();
        mkdirSync(s.empty);
        copyFileSync(APP, join(s.empty, "Billet-2026-11-12-175102.ips"));
        copyFileSync(RUNNER, join(s.empty, "old.ips"));
        utimesSync(join(s.empty, "old.ips"), new Date(1000), new Date(1000));
        const failingXcresult = (args: ReadonlyArray<string>) =>
          args[0] === "atos" ? s.xcrun(args) : undefined;
        const r = yield* inReport(
          collectCrashes({
            since: 10_000,
            bundles: [{ path: "/b.xcresult", tests: { testNodes } }],
            products: [s.products],
            tmp: join(s.dir, "tmp"),
            diagnosticReports: [s.empty],
          }),
          { xcrun: failingXcresult },
        );
        expect(r.crashes.map((c) => [c.process, c.source, c.test])).toEqual([
          [
            "Billet",
            "DiagnosticReports",
            "OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack",
          ],
        ]);
        expect(r.crashes[0]!.symbolication.status).toBe("full");
        expect(r.problems[0]).toMatch(/could not export/);
      }),
  );

  it("lists failed tests that crashed", () => {
    expect(crashedTests(testNodes).map((t) => t.id)).toEqual([
      "OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack",
    ]);
  });

  it.effect("reads Mach-O UUIDs, thin and universal", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "wb-macho-"));
      writeFileSync(join(dir, "thin"), machO(DEBUG_DYLIB_UUID));
      writeFileSync(
        join(dir, "fat"),
        universalBinary(machO("11111111-2222-3333-4444-555555555555")),
      );
      expect(yield* inReport(machOUuids(join(dir, "thin")))).toEqual([
        { arch: "arm64", uuid: DEBUG_DYLIB_UUID },
      ]);
      expect(yield* inReport(machOUuids(join(dir, "fat")))).toEqual([
        { arch: "arm64", uuid: "11111111-2222-3333-4444-555555555555" },
      ]);
      expect(yield* inReport(machOUuids(join(dir, "missing")))).toEqual([]);
    }),
  );

  it("cuts directories, ids and addresses out of text that leaves the runner", () => {
    expect(
      scrub(
        "Fatal error: Index out of range at /Users/runner/work/app/Sources/Feed.swift:42 for jane@example.com",
      ),
    ).toBe("Fatal error: Index out of range at Feed.swift:42 for …@…");
    expect(
      scrub(
        "device 78484D58-96B7-4737-B11F-F84B21261A22 key AAAAAAAA1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA XPC_ERROR_CONNECTION_INTERRUPTED",
      ),
    ).toBe("device … key … XPC_ERROR_CONNECTION_INTERRUPTED");
  });
});
