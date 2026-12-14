import { join } from "node:path";
import { type Crash, MAX_CRASHES } from "@warmbuild/api/ci-report/crashes";
import { Effect, FileSystem, Schema } from "effect";
import { home } from "@warmbuild/core/environment-variables";
import { modifiedAt, namesIn, readJsonIfPresent, readTextIfPresent } from "@warmbuild/core/files";
import { Xcrun } from "@warmbuild/xcode/xcrun";
import type { CrashedTest } from "./crashed-tests.ts";
import { type Ips, parseIps } from "./ips.ts";

const ipsFilesIn = (dir: string) =>
  Effect.map(namesIn(dir), (names) =>
    names.filter((name) => name.endsWith(".ips")).map((name) => join(dir, name)),
  );

const readIps = (path: string) =>
  Effect.map(readTextIfPresent(path), (text) => (text === undefined ? null : parseIps(text)));

const isModifiedSince = (file: string, since: number) =>
  Effect.map(modifiedAt(file), (modified) => modified >= since);

export const recentReports = Effect.fn("recentReports")(function* (
  dirs: ReadonlyArray<string>,
  since: number,
) {
  const perDirectory = yield* Effect.forEach(dirs, ipsFilesIn);
  const files = perDirectory.flat();
  return yield* Effect.filter(files, (file) => isModifiedSince(file, since));
});

export const defaultReportDirs = Effect.map(home, (homeDir) => [
  join(homeDir ?? "", "Library/Logs/DiagnosticReports"),
]);

const fromJob = (ips: Ips) => {
  const path = ips.body.procPath ?? "";
  const name = ips.body.procName ?? "";
  return (
    path.includes("/CoreSimulator/Devices/") ||
    path.includes("/Build/Products/") ||
    path.includes("/DerivedData/") ||
    name.startsWith("xctest")
  );
};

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

const exportedReports = (dir: string) =>
  Effect.gen(function* () {
    const manifest = yield* readJsonIfPresent(join(dir, "manifest.json"), Manifest);
    if (manifest === undefined) return yield* ipsFilesIn(dir);
    return ipsInManifest(dir, manifest);
  });

// An xcresulttool without --test-id exports only the failures' attachments.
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
    const failuresOnly = yield* xcrun.run([...exportArgs, "--only-failures"]);
    return failuresOnly !== undefined;
  });

export interface FoundCrash {
  readonly ips: Ips;
  readonly test: string | null;
  readonly source: Crash["source"];
}

// The result bundle's copy, tied to a test, is found first and wins over the same report on disk.
const crashKey = (ips: Ips, file: string) => ips.header.incident_id ?? file;

const keepExportedReports = Effect.fnUntraced(function* (
  out: string,
  testId: string,
  found: Map<string, FoundCrash>,
) {
  const files = yield* exportedReports(out);
  for (const file of files) {
    const ips = yield* readIps(file);
    if (ips) found.set(crashKey(ips, file), { ips, test: testId, source: "result bundle" });
  }
});

export const fromResultBundles = Effect.fn("fromResultBundles")(function* (
  crashed: ReadonlyArray<CrashedTest & { readonly bundle: string }>,
  tmp: string,
  found: Map<string, FoundCrash>,
  problems: Array<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.ignore(fileSystem.makeDirectory(tmp, { recursive: true }));
  for (const [index, test] of crashed.slice(0, MAX_CRASHES).entries()) {
    const out = join(tmp, `attachments-${index}`);
    yield* Effect.ignore(fileSystem.makeDirectory(out, { recursive: true }));
    const exported = yield* exportAttachments(test, out);
    if (!exported) {
      problems.push(`crash reports of ${test.id}: xcresulttool could not export them`);
      continue;
    }
    yield* keepExportedReports(out, test.id, found);
  }
});

const testOf = (ips: Ips, crashed: ReadonlyArray<CrashedTest>) => {
  const names = [
    ips.body.bundleInfo?.CFBundleIdentifier,
    ips.body.procName,
    ips.header.bundleID,
  ].filter((name): name is string => !!name);
  const named = crashed.find((test) =>
    test.messages.some((message) => names.some((name) => message.includes(name))),
  );
  return named ?? (crashed.length === 1 ? crashed[0] : undefined);
};

export const fromDiagnosticReports = (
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
