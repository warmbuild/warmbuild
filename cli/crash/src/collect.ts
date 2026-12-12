import { join } from "node:path";
import { type Crash, crashSignature, MAX_CRASHES } from "@warmbuild/api/Crashes";
import { Effect, FileSystem, Schema } from "effect";
import { home } from "@warmbuild/core/environment-variables";
import { modifiedAt, namesIn, readJsonIfPresent, readTextIfPresent } from "@warmbuild/core/files";
import type { TestNode } from "@warmbuild/xcode/xcresult";
import { Xcrun } from "@warmbuild/xcode/xcrun";
import {
  crashText,
  exceptionOf,
  type Ips,
  parseIps,
  reasonOf,
  scrub,
  threadLabel,
  topFrames,
} from "./ips.ts";
import { type ReportSymbols, symbolicate } from "./symbolicate.ts";

// The crashes of a job's tests: crash reports (.ips) attached to failed tests in the result
// bundles, and those macOS wrote to ~/Library/Logs/DiagnosticReports since the job started
// (Simulator apps, test hosts and runners). A job with no failed test that crashed and no new
// report does nothing more than list one directory.

export interface BundleTests {
  readonly path: string;
  readonly tests?: { readonly testNodes?: ReadonlyArray<TestNode> | undefined } | undefined;
}

export interface CrashOptions {
  readonly since: number;
  readonly bundles: ReadonlyArray<BundleTests>;
  // Build/Products directories of the job's DerivedData.
  readonly products: ReadonlyArray<string>;
  // Removed when done: exported attachments (screen recordings too) and linked dSYMs.
  readonly tmp: string;
  // Default ~/Library/Logs/DiagnosticReports.
  readonly diagnosticReports?: ReadonlyArray<string>;
}

export interface CrashResult {
  readonly crashes: Array<Crash>;
  readonly problems: Array<string>;
}

// ---- Failed tests that crashed

const CRASH_MESSAGE = /crash|unexpected exit|lost connection to the test/i;
// Report fields hold 300 characters.
const FIELD_CHARS = 300;

// A failed test that crashed: its id as -only-testing takes it (target/class/method), the id
// xcresulttool takes (class/method()), and its failure messages.
interface CrashedTest {
  readonly id: string;
  readonly nodeIdentifier: string;
  readonly messages: ReadonlyArray<string>;
}

const isTestBundle = (node: TestNode) =>
  node.nodeType === "Unit test bundle" || node.nodeType === "UI test bundle";

const failureMessages = (nodes: ReadonlyArray<TestNode>): Array<string> =>
  nodes.flatMap((node) => [
    ...(node.nodeType === "Failure Message" && node.name ? [node.name] : []),
    ...failureMessages(node.children ?? []),
  ]);

const crashedTest = (node: TestNode, bundle: string): Array<CrashedTest> => {
  const messages = failureMessages(node.children ?? []);
  if (node.result === "Passed" || !messages.some((message) => CRASH_MESSAGE.test(message))) {
    return [];
  }
  const nodeIdentifier = node.nodeIdentifier ?? node.name ?? "";
  const name = nodeIdentifier.replace(/\(\)$/, "");
  const id = (bundle ? `${bundle}/${name}` : name).slice(0, FIELD_CHARS);
  return [{ id, nodeIdentifier, messages }];
};

const crashedIn = (nodes: ReadonlyArray<TestNode>, bundle: string): Array<CrashedTest> =>
  nodes.flatMap((node) => {
    if (isTestBundle(node)) return crashedIn(node.children ?? [], node.name ?? "");
    if (node.nodeType === "Test Case") return crashedTest(node, bundle);
    return crashedIn(node.children ?? [], bundle);
  });

export const crashedTests = (nodes: ReadonlyArray<TestNode>): Array<CrashedTest> =>
  crashedIn(nodes, "");

// ---- Crash report files

const ipsFilesIn = (dir: string) =>
  Effect.map(namesIn(dir), (names) =>
    names.filter((name) => name.endsWith(".ips")).map((name) => join(dir, name)),
  );

const readIps = (path: string) =>
  Effect.map(readTextIfPresent(path), (text) => (text === undefined ? null : parseIps(text)));

// Crash reports macOS wrote since the job started.
const recentReports = (dirs: ReadonlyArray<string>, since: number) =>
  Effect.gen(function* () {
    const files = (yield* Effect.forEach(dirs, ipsFilesIn)).flat();
    return yield* Effect.filter(files, (file) =>
      Effect.map(modifiedAt(file), (modified) => modified >= since),
    );
  });

const defaultReportDirs = Effect.map(home, (homeDir) => [
  join(homeDir ?? "", "Library/Logs/DiagnosticReports"),
]);

// A process the job ran: an app in a Simulator, a build product, a test runner.
const fromJob = (ips: Ips) => {
  const path = ips.body.procPath ?? "";
  const name = ips.body.procName ?? "";
  return (
    /\/CoreSimulator\/Devices\//.test(path) ||
    /\/Build\/Products\//.test(path) ||
    /\/DerivedData\//.test(path) ||
    /^xctest/.test(name)
  );
};

// ---- Attachments exported from a result bundle

// What `xcresulttool export attachments` writes beside the files: per test, its attachments.
const Manifest = Schema.Array(
  Schema.Struct({
    testIdentifier: Schema.optional(Schema.String),
    attachments: Schema.optional(
      Schema.Array(
        Schema.Struct({
          exportedFileName: Schema.optional(Schema.String),
          suggestedHumanReadableName: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
);
type Manifest = typeof Manifest.Type;

const ipsInManifest = (dir: string, manifest: Manifest) =>
  manifest.flatMap((entry) =>
    (entry.attachments ?? [])
      .filter((attachment) => attachment.exportedFileName)
      .filter((attachment) =>
        /\.ips$/i.test(attachment.suggestedHumanReadableName ?? attachment.exportedFileName!),
      )
      .map((attachment) => join(dir, attachment.exportedFileName!)),
  );

// Without a readable manifest, any crash report in the directory.
const exportedReports = (dir: string) =>
  Effect.gen(function* () {
    const manifest = yield* readJsonIfPresent(join(dir, "manifest.json"), Manifest);
    if (manifest === undefined) return yield* ipsFilesIn(dir);
    return ipsInManifest(dir, manifest);
  });

// Only this test's attachments; an xcresulttool without --test-id exports the failures'.
const exportAttachments = (test: CrashedTest & { readonly bundle: string }, out: string) =>
  Effect.gen(function* () {
    const xcrun = yield* Xcrun;
    const exportArgs = [
      "xcresulttool",
      "export",
      "attachments",
      "--path",
      test.bundle,
      "--output-path",
      out,
    ];
    const forTest = yield* xcrun.run([...exportArgs, "--test-id", test.nodeIdentifier]);
    if (forTest !== undefined) return true;
    return (yield* xcrun.run([...exportArgs, "--only-failures"])) !== undefined;
  });

// ---- Collecting

interface FoundCrash {
  readonly ips: Ips;
  readonly test: string | null;
  readonly source: Crash["source"];
}

// By incident id: the result bundle's copy (tied to a test) wins over the same report on disk.
const crashKey = (ips: Ips, file: string) => ips.header.incident_id ?? file;

const fromResultBundles = (
  crashed: ReadonlyArray<CrashedTest & { readonly bundle: string }>,
  tmp: string,
  found: Map<string, FoundCrash>,
  problems: Array<string>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.ignore(fileSystem.makeDirectory(tmp, { recursive: true }));
    let exported = 0;
    for (const test of crashed.slice(0, MAX_CRASHES)) {
      const out = join(tmp, `attachments-${exported}`);
      exported++;
      yield* Effect.ignore(fileSystem.makeDirectory(out, { recursive: true }));
      if (!(yield* exportAttachments(test, out))) {
        problems.push(`crash reports of ${test.id}: xcresulttool could not export them`);
        continue;
      }
      for (const file of yield* exportedReports(out)) {
        const ips = yield* readIps(file);
        if (ips) found.set(crashKey(ips, file), { ips, test: test.id, source: "result bundle" });
      }
    }
  });

// The failed test whose message names the process, or the only one that crashed.
const testOf = (ips: Ips, crashed: ReadonlyArray<CrashedTest>) => {
  const names = [ips.body.bundleInfo?.CFBundleIdentifier, ips.body.procName, ips.header.bundleID]
    .filter((name): name is string => !!name);
  const named = crashed.find((test) =>
    test.messages.some((message) => names.some((name) => message.includes(name))),
  );
  return named ?? (crashed.length === 1 ? crashed[0] : undefined);
};

const fromDiagnosticReports = (
  files: ReadonlyArray<string>,
  crashed: ReadonlyArray<CrashedTest>,
  found: Map<string, FoundCrash>,
) =>
  Effect.gen(function* () {
    for (const file of files) {
      const ips = yield* readIps(file);
      if (!ips || !fromJob(ips) || found.has(crashKey(ips, file))) continue;
      const test = testOf(ips, crashed);
      found.set(crashKey(ips, file), { ips, test: test?.id ?? null, source: "DiagnosticReports" });
    }
  });

// "2026-11-12 17:50:15.0071 +0000", the reports' time format.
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
    // Green runs end here.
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
