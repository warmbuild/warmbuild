import { type Crash, crashSignature, MAX_CRASHES } from "@warmbuild/api/ci-report/crashes";
import { Effect, FileSystem } from "effect";
import type { TestNode } from "@warmbuild/xcode/xcresult";
import {
  defaultReportDirs,
  type FoundCrash,
  fromDiagnosticReports,
  fromResultBundles,
  recentReports,
} from "./crash-reports.ts";
import { crashText } from "./crash-text.ts";
import { crashedTests } from "./crashed-tests.ts";
import { exceptionOf, type Ips, reasonOf, scrub, threadLabel, topFrames } from "./ips.ts";
import { type ReportSymbols, symbolicate } from "./symbolicate.ts";

export interface BundleTests {
  readonly path: string;
  readonly tests?: { readonly testNodes?: ReadonlyArray<TestNode> | undefined } | undefined;
}

export interface CrashOptions {
  readonly since: number;
  readonly bundles: ReadonlyArray<BundleTests>;
  readonly products: ReadonlyArray<string>;
  readonly tmp: string;
  readonly diagnosticReports?: ReadonlyArray<string>;
}

export interface CrashResult {
  readonly crashes: Array<Crash>;
  readonly problems: Array<string>;
}

const FIELD_CHARS = 300;

const REPORT_TIME = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(\.\d+)? ([+-]\d\d)(\d\d)$/;

export const reportTime = (ips: Ips) => {
  const match = REPORT_TIME.exec(ips.body.captureTime ?? ips.header.timestamp ?? "");
  if (!match) return 0;
  const [, date, time, fraction, zoneHours, zoneMinutes] = match;
  // Date.parse takes milliseconds: three digits of the fraction.
  const millis = (fraction ?? "").slice(0, 4);
  return Date.parse(`${date}T${time}${millis}${zoneHours}:${zoneMinutes}`);
};

const versionOf = (ips: Ips) => {
  const info = ips.body.bundleInfo;
  const build = info?.CFBundleVersion ? ` (${info.CFBundleVersion})` : "";
  return `${info?.CFBundleShortVersionString ?? ""}${build}`;
};

const crashOf = (
  found: FoundCrash,
  symbols: ReportSymbols,
  summary: { readonly ms: number; readonly dsymutil: boolean },
): Crash => {
  const body = found.ips.body;
  const frames = topFrames(body, symbols.lookup);
  const exception = exceptionOf(body);
  return {
    process: scrub(body.procName ?? found.ips.header.name ?? "?", FIELD_CHARS),
    bundleId: scrub(
      body.bundleInfo?.CFBundleIdentifier ?? found.ips.header.bundleID ?? "",
      FIELD_CHARS,
    ),
    version: scrub(versionOf(found.ips), FIELD_CHARS),
    at: reportTime(found.ips),
    exception: scrub(exception, FIELD_CHARS),
    reason: reasonOf(body),
    thread: threadLabel(body),
    frames,
    test: found.test,
    signature: crashSignature(exception, frames),
    source: found.source,
    symbolication: {
      status: symbols.status,
      ms: summary.ms,
      dsymutil: summary.dsymutil,
      note: symbols.note.slice(0, FIELD_CHARS),
    },
    text: crashText(found.ips, symbols.lookup, found.test),
  };
};

const collectIn = (options: CrashOptions) =>
  Effect.gen(function* () {
    const problems: Array<string> = [];
    const crashed = options.bundles.flatMap((bundle) =>
      crashedTests(bundle.tests?.testNodes ?? []).map((test) => ({ ...test, bundle: bundle.path })),
    );
    const dirs = options.diagnosticReports ?? (yield* defaultReportDirs);
    const recent = yield* recentReports(dirs, options.since);
    if (crashed.length === 0 && recent.length === 0) return { crashes: [], problems };

    const found = new Map<string, FoundCrash>();
    if (crashed.length > 0) yield* fromResultBundles(crashed, options.tmp, found, problems);
    yield* fromDiagnosticReports(recent, crashed, found);
    if (found.size === 0) return { crashes: [], problems };

    const oldestFirst = [...found.values()]
      .sort((a, b) => reportTime(a.ips) - reportTime(b.ips))
      .slice(0, MAX_CRASHES);
    const symbols = yield* symbolicate(
      oldestFirst.map((crash) => crash.ips),
      { products: options.products, tmp: options.tmp },
    );
    const crashes = oldestFirst.map((crash, index) =>
      crashOf(crash, symbols.reports[index]!, symbols),
    );
    const result: CrashResult = { crashes, problems };
    return result;
  });

const removeTree = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.ignore(fileSystem.remove(path, { recursive: true, force: true }));
  });

export const collectCrashes = Effect.fn("collectCrashes")(function* (options: CrashOptions) {
  const result: CrashResult = yield* collectIn(options).pipe(
    Effect.ensuring(removeTree(options.tmp)),
  );
  return result;
});
