import { join, resolve } from "node:path";
import { Effect, Result } from "effect";
import { parseActivityLog } from "@warmbuild/xcode/activity-log";
import { summarizeBuild } from "./build-summary.ts";
import { activityLogs, findDerivedData } from "@warmbuild/xcode/derived-data";
import { home } from "@warmbuild/core/environment-variables";
import { readBytesIfPresent } from "@warmbuild/core/files";
import { savedLine } from "@warmbuild/core/saved-line";
import { plainStyle, type Style } from "@warmbuild/core/terminal-output";

// What `warmbuild run` says when the build ends. Its own server counts the lookups that reach it,
// but Xcode first looks in its on-disk cache (COMPILATION_CACHE_CAS_PATH): a build that found
// every task there never asks the server. Such a build's log still has a `Cache hit` or
// `Cache miss` line per compile task, so the log counts them instead.

export interface CacheCounts {
  readonly hits: number;
  readonly misses: number;
}

export type RunLookups =
  // The server was asked: its counts.
  | ({ readonly source: "server" } & CacheCounts)
  // Only this Mac's on-disk cache answered: the build log's counts.
  | ({ readonly source: "local" } & CacheCounts)
  // The build log has no compile task with a cache result: nothing was compiled.
  | { readonly source: "up-to-date" }
  // The server was asked nothing and no build log was found.
  | { readonly source: "unknown" };

const LOCAL_NOTE = "this Mac's cache, no request to Warmbuild";
const UP_TO_DATE_LINE = "nothing to compile, the build was up to date";
const UNKNOWN_LINE =
  "the cache server was asked nothing: Xcode compiled nothing or found every task in this " +
  "Mac's cache (no build log to count them)";

const askedAnything = (counts: CacheCounts) => counts.hits + counts.misses > 0;

// The server's counts when it was asked anything, else the build log's (undefined: none found).
export const runLookups = (server: CacheCounts, fromLog: CacheCounts | undefined): RunLookups => {
  if (askedAnything(server)) return { source: "server", ...server };
  if (fromLog === undefined) return { source: "unknown" };
  if (!askedAnything(fromLog)) return { source: "up-to-date" };
  return { source: "local", ...fromLog };
};

// The hits and misses the line and the cold-build estimate count.
export const countedLookups = (lookups: RunLookups): CacheCounts =>
  lookups.source === "server" || lookups.source === "local"
    ? { hits: lookups.hits, misses: lookups.misses }
    : { hits: 0, misses: 0 };

// The build's last line, after "warmbuild: ".
export const runSummaryLine = (
  lookups: RunLookups,
  estimatedSavedMs: number | null,
  style: Style = plainStyle,
): string => {
  if (lookups.source === "up-to-date") return UP_TO_DATE_LINE;
  if (lookups.source === "unknown") return style.dim(UNKNOWN_LINE);
  const counts = { hits: lookups.hits, misses: lookups.misses, estimatedSavedMs };
  // Not undefined: the lookups above counted at least one task.
  const line = savedLine(counts, style) ?? "";
  if (lookups.source === "server") return line;
  return `${line} ${style.dim(`(${LOCAL_NOTE})`)}`;
};

// ---- The build log

// Xcode's default DerivedData, where a build without -derivedDataPath writes its logs.
const XCODE_DERIVED_DATA = "Library/Developer/Xcode/DerivedData";

const flagValue = (args: ReadonlyArray<string>, flag: string) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};

// Where the build's DerivedData folders are: its -derivedDataPath, or below Xcode's default.
export const derivedDataRoot = (args: ReadonlyArray<string>, cwd: string, homeDir: string) => {
  const given = flagValue(args, "-derivedDataPath");
  if (given !== undefined) return resolve(cwd, given);
  return homeDir ? join(homeDir, XCODE_DERIVED_DATA) : undefined;
};

const countsInLog = (file: string) =>
  Effect.gen(function* () {
    const bytes = yield* readBytesIfPresent(file);
    if (bytes === undefined) return undefined;
    const parsed = parseActivityLog(bytes);
    if (Result.isFailure(parsed)) return undefined;
    const build = summarizeBuild(parsed.success);
    const counts: CacheCounts = { hits: build.cacheHits, misses: build.cacheMisses };
    return counts;
  });

const addCounts = (sum: CacheCounts, counts: CacheCounts): CacheCounts => ({
  hits: sum.hits + counts.hits,
  misses: sum.misses + counts.misses,
});

// The compile tasks Xcode found in its cache and missed, from the build logs written since
// `since`; undefined when there is no readable one.
export const buildLogCounts = Effect.fn("buildLogCounts")(function* (
  args: ReadonlyArray<string>,
  cwd: string,
  since: number,
) {
  const root = derivedDataRoot(args, cwd, (yield* home) ?? "");
  if (root === undefined) return undefined;
  const derived = yield* findDerivedData([root]);
  const logs = yield* activityLogs(derived, "Build", since);
  const counted = yield* Effect.forEach(logs, (log) => countsInLog(log.path));
  const readable = counted.filter((counts) => counts !== undefined);
  if (readable.length === 0) return undefined;
  return readable.reduce(addCounts, { hits: 0, misses: 0 });
});
