import { type Crash, crashSignature } from "@warmbuild/api/crashes";
import { answer, DAY, NOW, REPO } from "./preview-scenario.ts";
import { latest } from "./preview-latest-job.ts";

const crashFrames: Crash["frames"] = [
  {
    module: "libsystem_kernel.dylib",
    symbol: "__pthread_kill",
    file: null,
    line: null,
    own: false,
  },
  { module: "libsystem_c.dylib", symbol: "abort", file: null, line: null, own: false },
  {
    module: "libswiftCore.dylib",
    symbol: "_assertionFailure(_:_:file:line:flags:)",
    file: null,
    line: null,
    own: false,
  },
  {
    module: "App.debug.dylib",
    symbol: "CartStore.applyCoupon(_:)",
    file: "CartStore.swift",
    line: 88,
    own: true,
  },
  {
    module: "App.debug.dylib",
    symbol: "closure #1 in CheckoutView.body.getter",
    file: "CheckoutView.swift",
    line: 41,
    own: true,
  },
  {
    module: "SwiftUICore",
    symbol: "ButtonAction.callAsFunction()",
    file: null,
    line: null,
    own: false,
  },
];
const crash: Crash = {
  process: "App",
  bundleId: "com.acme.app",
  version: "3.2 (412)",
  at: NOW - 3600_000,
  exception: "EXC_BREAKPOINT (SIGTRAP)",
  reason: "Fatal error: Index out of range",
  thread: "com.apple.main-thread",
  frames: crashFrames,
  test: "AppUITests/CheckoutFlowTests/testApplyingTwoCouponsKeepsTheCheaperOneAndShowsAWarning",
  signature: crashSignature("EXC_BREAKPOINT (SIGTRAP)", crashFrames),
  source: "result bundle",
  symbolication: { status: "full", ms: 2400, dsymutil: false, note: "" },
  text: [
    "Process:             App",
    "Identifier:          com.acme.app",
    "",
    "Exception Type:      EXC_BREAKPOINT (SIGTRAP)",
    "",
    "Thread 0 Crashed:: Dispatch queue: com.apple.main-thread",
    ...crashFrames.map(
      (frame, i) =>
        `${String(i).padEnd(4)}${frame.module.padEnd(32)} ${frame.symbol}${frame.file ? ` (${frame.file}:${frame.line})` : ""}`,
    ),
  ].join("\n"),
};
export const crashRows = [
  {
    id: 1036,
    createdAt: NOW - 3600_000,
    report: {
      job: { runId: "9000036", runAttempt: 1, ref: "refs/pull/1190/merge", pr: 1190, sha: "abc" },
      crashes: [crash],
    },
  },
  {
    id: 1030,
    createdAt: NOW - 2 * DAY,
    report: {
      job: { runId: "9000030", runAttempt: 1, ref: "refs/heads/main", pr: null, sha: "def" },
      crashes: [crash],
    },
  },
];

export const crashRoutes = {
  crash: () =>
    answer(() => ({
      repository: REPO,
      reportId: 1036,
      index: 0,
      job: { ...latest.job, runId: "9000036", ref: "refs/pull/1190/merge", pr: 1190 },
      crash,
    })),
};
