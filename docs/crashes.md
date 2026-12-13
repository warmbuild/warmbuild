# Crashes in the CI report

When an app, a test host or a UI test runner crashes during `xcodebuild test`, the Action's post step
puts a readable crash in the job summary and the dashboard: the exception and signal, the crashing
thread's top frames as ``Module`function`` with `File.swift:line`, the test that was running, and the
full symbolicated report. Code: `packages/cli/crash`, `packages/api/src/ci-report/crashes.ts`,
`apps/dashboard/app/crashes/crashes.tsx`.

The case it was built for: billet's run 43266519149 on main. `OurioUITests/RearrangeRoomTests/
testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack` failed with "com.ourio.app crashed"; the stack had
to be dug out of the result bundle by hand. The report now says:

```text
`OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack` failed: **Billet** (com.ourio.app) crashed: EXC_CRASH (SIGABRT) — METAL Connection to SimMetalHost (version=L10/R10, profile=6) XPC service was lost: XPC_ERROR_CONNECTION_INTERRUPTED

MTLSimDriver`MTLSimulator_encountered_XPC_error(char const*, int)
MTLSimDriver`sendXPCMessageWithReplySync(NSObject<OS_xpc_object>*, NSObject<OS_xpc_object>*)
MTLSimDriver`-[MTLSimDevice newBufferWithLength:options:pointer:copyBytes:deallocator:]
CoreRE`re::ecs2::SkeletalPoseBufferComponent::update(re::RenderManager const&, unsigned long long, bool)
…
Same crash as run … on main. Full symbolicated report
```

(The same run also has the UI test runner's own SIGTRAP in `XCTCrashLogTracker.waitForPendingCrashlogs()`,
reported as a second crash under the same test.) Both reports are test fixtures:
`packages/cli/report/test/crash/fixtures/crash-*.ips`.

## Collect

`collectCrashes` (`packages/cli/crash/src/collect.ts`) runs inside `warmbuild ci-report`, after the result bundles:

- **Is there a crash?** A failed test whose failure message mentions a crash (`… crashed`, `Crash: …`,
  `unexpected exit`), from the `test-results tests` JSON the report reads anyway, or a `.ips` in
  `~/Library/Logs/DiagnosticReports` newer than the job's start. Neither: nothing else runs. A green
  run pays one directory listing.
- **Result bundle.** XCTest attaches the crash report to the test (`Crash: Billet`, type
  `com.apple.ips`). `xcresulttool export attachments --test-id <test>` exports that test's
  attachments with a `manifest.json` naming the test; only `.ips` files are read.
- **DiagnosticReports.** macOS writes Simulator crashes there too. Only JSON crash reports
  (bug_type 309) of processes the job ran (in a Simulator device, the build products or DerivedData,
  or `xctest`) count. One already exported from the bundle (same incident id) is skipped; otherwise
  it is tied to the failed test whose message names its bundle id or process.

At most 10 crashes per job, oldest first.

## Symbolicate on the runner

Crash reports already name most frames: macOS symbolicates the OS's images, and a Debug build keeps
its symbol table, so the app's frames have function names. File and line need the debug info:

- The job's own images in the report (not the OS, the Simulator runtime or Xcode's test frameworks)
  are matched by UUID (read from Mach-O load commands, `packages/cli/crash/src/mach-o.ts`) with files of the same name
  in DerivedData's `Build/Products` and with every dSYM there; the copy installed in the Simulator is
  a fallback.
- `xcrun atos -o <dSYM or binary> -arch … -l <load address> <addresses…>`, one call per image.
  With a dSYM (Release, or `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym`) atos reads it. A Debug
  build has no dSYM, but its binary's debug map points at the object files still in
  `Intermediates.noindex`, which atos follows.
- Only when atos finds no lines in a binary: `xcrun dsymutil <binary> -o <tmp>/<uuid>.dSYM` links the
  debug map into a dSYM, then atos again. The crash records `symbolication.ms` and `dsymutil`, so the
  dashboard shows what it cost per job. The nightly crash e2e job prints `dsymutil`'s time on the
  fixture's debug dylib for comparison.

Every `xcrun` call shares the report's budget (`report-budget`, 90 s) with `xcresulttool`. Crashes
come last; when the budget is gone, they keep the names the report had and `problems` says
"symbolication cut short".

`symbolication.status`: `full` (every own frame on the crashing thread has file and line),
`partial`, `names` (the report's names only; the note says which images had no binary or dSYM),
`none` (no own frames on the crashing thread, e.g. a Metal driver abort).

## What leaves the runner

Same rules as the rest of the CI report: names, numbers and file names, never source, directories,
environment or logs.

- Per crash: process, bundle id, version, time, exception and signal, the termination reason and
  Swift or Objective-C runtime message (one line, 300 characters, directories cut, UUIDs, long
  tokens and e-mail addresses replaced), the crashing thread's queue, its top 12 frames (module,
  function, file name, line), the test, the signature.
- `text`: the whole report as Xcode's Organizer shows it (header, exception, every thread's frames
  with file:line, binary images by name, architecture and UUID), at most 48 KB. No paths, registers,
  instruction bytes, environment or the report's other fields. When the CI report would pass 256 KB,
  texts are dropped first (all but the first two, then those).

## Report

- **Job summary.** After the timing tables, a _Crashes_ section: under each failed test, the
  crashed process, exception and reason, six frames below the abort, "Same crash as run N on main"
  (the newest earlier job with the same signature, preferring branches over pull requests, from
  `GET /v1/insights` after the upload) and a link to the dashboard page with the full report. The
  full text is also printed in a collapsed group of the post step's log.
- **Dashboard.** The CI page's _Crashes_ card groups the last 60 jobs' crashes by signature: process
  and exception, the first frame in the app's own code (else the first below the abort), the test,
  jobs (with a _repeats_ badge), the last run. _Report_ opens `#/t/<tenant>/ci/<owner>/<repo>/crash/
  <report id>/<index>`: frames table and full text, from `GET /api/tenants/:t/ci-reports/:id/crashes/
  :index`. Insights carry no crash texts.
- **Signature** (`crashSignature`): the exception type and the top three frames below the plumbing
  (`abort`, `__pthread_kill`, Swift's `_assertionFailure`, `objc_exception_throw`…) as
  ``module`function``, offsets, addresses and closure numbers removed, hashed. Lines do not count, so
  the same crash after an unrelated edit groups with the earlier one.

## Server-side symbolication (not built)

Crashes from TestFlight or the App Store arrive without the build's DerivedData, so they would need
dSYMs stored ahead of time. That would be a separate, optional step:

- After an archive, the Action (or `warmbuild dsyms upload`) uploads each dSYM's DWARF file keyed by
  its UUID to R2 (`dsyms/<tenant>/<uuid>`), skipping UUIDs already stored. A crash's images name the
  UUIDs to fetch.
- Workers cannot run `atos`. The Worker would read line tables with a DWARF reader compiled to Wasm
  (gimli/addr2line) using range reads from R2, or run in a Cloudflare Container with `llvm-symbolizer`.
- Cost: an app's dSYMs are 50–500 MB per archive (zstd about a quarter of that). At R2's $0.015 per
  GB-month and two archives a week kept 90 days, about 26 archives × 100 MB compressed ≈ 2.6 GB,
  $0.04 per app per month; uploads are class A operations ($4.50 per million, negligible). Upload time
  on a hosted runner, 10–30 s per archive. Symbolicating one crash: a few range reads and tens of
  milliseconds of CPU.

CI crashes do not need any of this: their DerivedData is on the runner.
