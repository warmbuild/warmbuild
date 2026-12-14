import { basename, join } from "node:path";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { Effect, Result, Schema } from "effect";
import { parseActivityLog } from "./activity-log.ts";
import { activityLogs } from "./derived-data.ts";
import { readBytesIfPresent, readJsonIfPresent } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";

export interface PackagesResult {
  readonly packages: CiReport["packages"];
  readonly problems: ReadonlyArray<string>;
}

const MAX_PACKAGE_LOGS = 20;
const MAX_RESOLVED_FILES = 20;
// git answers from the index; a stuck one must not hold up the report.
const GIT_TIMEOUT = "20 seconds";
const PROBLEM_CHARS = 200;

const FETCH = new RegExp(
  "^(Fetching from|Updating from|Cloning|Creating working copy of package|Checking out)\\b",
);
const VENDORED = /(^|\/)(\.build|Pods|Carthage|node_modules)\//;
const REMOTE_LOCATION = /^(https?:|git@|ssh:)/;

const covered = (spans: ReadonlyArray<readonly [number, number]>) => {
  let total = 0;
  let end = -Infinity;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue;
    total += to - Math.max(from, end);
    end = to;
  }
  return total;
};

interface ResolveTimes {
  resolveMs: number | null;
  fetchMs: number | null;
}

const timeOne = (file: string, times: ResolveTimes, problems: Array<string>) =>
  Effect.gen(function* () {
    const present = yield* readBytesIfPresent(file);
    const bytes = present ?? new Uint8Array(0);
    const parsed = parseActivityLog(bytes);
    if (Result.isFailure(parsed)) {
      const why = parsed.failure.message.slice(0, PROBLEM_CHARS);
      problems.push(`package log ${basename(file)}: ${why}`);
      return;
    }
    const log = parsed.success;
    times.resolveMs = (times.resolveMs ?? 0) + Math.max(0, (log.end - log.start) * 1000);
    const spans = log.sections
      .filter((section) => FETCH.test(section.title))
      .map((section) => [section.start * 1000, section.end * 1000] as const);
    times.fetchMs = (times.fetchMs ?? 0) + covered(spans);
  });

const ResolvedFile = Schema.Struct({
  // Package.resolved version 2 and 3.
  pins: Schema.optional(
    Schema.Array(
      Schema.Struct({
        kind: Schema.optional(Schema.String),
        location: Schema.optional(Schema.String),
      }),
    ),
  ),
  object: Schema.optional(
    Schema.Struct({
      // Package.resolved version 1.
      pins: Schema.optional(
        Schema.Array(Schema.Struct({ repositoryURL: Schema.optional(Schema.String) })),
      ),
      // SourcePackages/workspace-state.json.
      dependencies: Schema.optional(
        Schema.Array(
          Schema.Struct({
            packageRef: Schema.optional(
              Schema.Struct({
                kind: Schema.optional(Schema.String),
                location: Schema.optional(Schema.String),
                identity: Schema.optional(Schema.String),
              }),
            ),
          }),
        ),
      ),
    }),
  ),
});
type ResolvedFile = typeof ResolvedFile.Type;

const isRemote = (kind: string | undefined, location: string | undefined) =>
  kind === "remoteSourceControl" || REMOTE_LOCATION.test(location ?? "");

const remoteLocations = (file: ResolvedFile): Array<string> | null => {
  if (file.pins) {
    return file.pins
      .filter((pin) => isRemote(pin.kind, pin.location))
      .map((pin) => pin.location ?? "");
  }
  if (file.object?.pins) {
    return file.object.pins
      .filter((pin) => REMOTE_LOCATION.test(pin.repositoryURL ?? ""))
      .map((pin) => pin.repositoryURL ?? "");
  }
  if (file.object?.dependencies) {
    return file.object.dependencies
      .filter((dependency) => dependency.packageRef?.kind === "remoteSourceControl")
      .map((dependency) => {
        const ref = dependency.packageRef;
        return ref?.location ?? ref?.identity ?? "";
      });
  }
  return null;
};

const pinKey = (location: string) => location.toLowerCase().replace(/\.git$/, "");

const pinsIn = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const pins = new Set<string>();
    let read = false;
    for (const file of files) {
      const decoded = yield* readJsonIfPresent(file, ResolvedFile);
      const locations = decoded === undefined ? null : remoteLocations(decoded);
      if (locations === null) continue;
      read = true;
      for (const location of locations) pins.add(pinKey(location));
    }
    return read ? pins.size : null;
  });

export const resolvedFilesIn = (workspace: string) =>
  Effect.map(
    outputIfSucceeds("git", ["-C", workspace, "ls-files", "-z", "--", "*Package.resolved"], {
      timeout: GIT_TIMEOUT,
    }),
    (output) =>
      (output ?? "")
        .split("\0")
        .filter((file) => file && !VENDORED.test(file))
        .slice(0, MAX_RESOLVED_FILES)
        .map((file) => join(workspace, file)),
  );

const remotePinsOf = (workspace: string, derived: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const resolvedFiles = yield* resolvedFilesIn(workspace);
    const fromCheckout = yield* pinsIn(resolvedFiles);
    if (fromCheckout !== null) return fromCheckout;
    return yield* pinsIn(derived.map((dir) => join(dir, "SourcePackages/workspace-state.json")));
  });

export const packagesOf = Effect.fn("packagesOf")(function* (
  derived: ReadonlyArray<string>,
  since: number,
  workspace: string,
) {
  const problems: Array<string> = [];
  const logs = yield* activityLogs(derived, "Package", since);
  const times: ResolveTimes = { resolveMs: null, fetchMs: null };
  for (const log of logs.slice(-MAX_PACKAGE_LOGS)) yield* timeOne(log.path, times, problems);
  const remotePins = yield* remotePinsOf(workspace, derived);
  const round = (ms: number | null) => (ms === null ? null : Math.round(ms));
  const packages: CiReport["packages"] =
    times.resolveMs === null && remotePins === null
      ? null
      : { resolveMs: round(times.resolveMs), fetchMs: round(times.fetchMs), remotePins };
  const result: PackagesResult = { packages, problems };
  return result;
});
