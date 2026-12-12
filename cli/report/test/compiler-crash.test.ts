import { describe, expect, it } from "vitest";
import { summarizeBuild } from "../src/build-summary.ts";
import { compilerCrashNotes } from "@warmbuild/xcode/compiler-crash";
import { parsedLog } from "./report-harness.ts";
import { slf } from "./slf.ts";

// What swift-frontend of Xcode 26.6 printed for Wikipedia's WMFComponents, shortened: an error on
// a member the SDK does not have, lost in a crash of the diagnostics cache.
const FILE = "/tmp/warmbuild/src/Components/Sources/Navigation Bar/BarConfiguring.swift";
const DUMP = [
  "Cache miss",
  "bad_optional_access was thrown in -fno-exceptions modePlease submit a bug report " +
    "(https://swift.org/contributing/#reporting-bugs) and include the crash backtrace.",
  "Stack dump:",
  "0.\tProgram arguments: /Applications/Xcode_26.6.app/…/swift-frontend -frontend -c",
  `4.\tWhile evaluating request TypeCheckPrimaryFileRequest(source_file "${FILE}")`,
  `6.\tWhile type-checking statement at [${FILE}:389:38 - line:394:5] RangeText="{`,
  `9.\tWhile type-checking statement at [${FILE}:391:13 - line:391:56] RangeText="return x"`,
  `10.\tWhile type-checking-target starting at ${FILE}:391:20`,
  "12 swift-frontend 0x1053e27d8 swift::CachingDiagnosticsProcessor::Implementation::" +
    "handleDiagnostic(swift::SourceManager&, swift::DiagnosticInfo const&) + 352",
  "15 swift-frontend 0x1062dc90c swift::constraints::MissingMemberFailure::diagnoseAsError()",
].join("\n");
const WITHOUT_CACHE_FRAME = DUMP.replace(/^12 .*\n/m, "");

const compile = (architecture: string, text: string) => ({
  signature:
    `SwiftCompile normal ${architecture} ${FILE} ` +
    "(in target 'WMFComponents' from project 'WMFComponents')",
  text,
});

describe("compiler crashes", () => {
  it("finds the innermost statement and whether the diagnostics cache was on the stack", () => {
    expect(compilerCrashNotes(DUMP)).toEqual([
      { path: FILE, line: 391, column: 20, hidesDiagnostic: true },
    ]);
    expect(compilerCrashNotes(WITHOUT_CACHE_FRAME)[0]!.hidesDiagnostic).toBe(false);
    expect(compilerCrashNotes("error: something\nCache miss")).toEqual([]);
    expect(compilerCrashNotes("Stack dump:\n0.\tProgram arguments: swift-frontend")).toEqual([]);
  });

  it("names each crashed statement once per build, with its target", () => {
    const build = summarizeBuild(
      parsedLog(
        slf([compile("arm64", DUMP), compile("x86_64", DUMP), compile("arm64", "Cache hit")]),
      ),
    );
    expect(build.compilerCrashes).toEqual([
      { file: FILE, line: 391, target: "WMFComponents", hidesDiagnostic: true },
    ]);
    expect(summarizeBuild(parsedLog(slf([compile("arm64", "Cache hit")]))).compilerCrashes).toBe(
      undefined,
    );
  });
});
