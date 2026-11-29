import { Schema } from "effect";
import { DISK_MEASURE_EVERY_MS } from "./disk-usage.ts";
import { SOURCE_ROOT } from "./Flags.ts";
import { formatBytes, lowDiskWarning } from "./local-tier-gc.ts";
import { savedLine } from "./saved-line.ts";

// What `warmbuild status` reports. The text and `--json` are both made from one StatusReport, so
// the JSON has every field the text shows. The JSON is a stable interface for scripts and coding
// agents: fields may be added (schemaVersion stays), a field renamed, removed or given another
// meaning raises schemaVersion.

// Raised only for a change that breaks a reader of the previous version.
export const STATUS_SCHEMA_VERSION = 1;

const HitCounts = {
  startedAt: Schema.Number,
  endedAt: Schema.Number,
  hits: Schema.Number,
  misses: Schema.Number,
  // hits / (hits + misses); 0 without lookups.
  hitRate: Schema.Number,
};

const WorktreeStatus = Schema.Struct({
  path: Schema.String,
  // False past 64 worktrees (or for a path Xcode's identifiers cannot tell apart): its builds
  // count only in the total.
  counted: Schema.Boolean,
  lastBuild: Schema.NullOr(Schema.Struct(HitCounts)),
  // What the worktree costs on disk: its DerivedData folders, at the last measurement (the
  // daemon measures every 10 minutes); null before the first.
  disk: Schema.NullOr(
    Schema.Struct({ bytes: Schema.Number, derivedData: Schema.Array(Schema.String) }),
  ),
});

// httpFailures by reason (Stats.ts's FailureReason).
const FailedRequests = Schema.Struct({
  network: Schema.Number,
  token: Schema.Number,
  key: Schema.Number,
  account: Schema.Number,
  server: Schema.Number,
});

const LastBuildStatus = Schema.Struct({
  ...HitCounts,
  remoteHits: Schema.Number,
  localHits: Schema.Number,
  mbDown: Schema.Number,
  mbUp: Schema.Number,
  httpFailures: Schema.Number,
  failedRequests: FailedRequests,
  // The time the hits saved, priced with this Mac's cold builds as the dashboard prices them
  // (time-saved.ts): an estimate. Null without hits.
  estimatedSavedMs: Schema.NullOr(Schema.Number),
});

const LocalTier = Schema.Struct({
  // The server's store, shared by every worktree.
  path: Schema.String,
  // Its size at the last measurement, and when that was; null before the first.
  bytes: Schema.NullOr(Schema.Number),
  measuredAt: Schema.NullOr(Schema.Number),
  // When garbage collection last swept it, and the size cap it kept; null before the first sweep.
  lastGcAt: Schema.NullOr(Schema.Number),
  maxBytes: Schema.NullOr(Schema.Number),
  // Free space on the store's disk now (null when it cannot be asked), and whether that is
  // below the reserve the sweep keeps free.
  freeBytes: Schema.NullOr(Schema.Number),
  lowDisk: Schema.Boolean,
});

const Diagnosis = Schema.Struct({
  id: Schema.String,
  detail: Schema.String,
  fix: Schema.NullOr(Schema.String),
});

export const StatusReport = Schema.Struct({
  schemaVersion: Schema.Literal(STATUS_SCHEMA_VERSION),
  // When the report was made (Unix ms): the reference for every "… ago" in the text.
  generatedAt: Schema.Number,
  // The cache serves builds: the daemon runs, the xcconfig points at it and its server answers.
  running: Schema.Boolean,
  pid: Schema.NullOr(Schema.Number),
  version: Schema.String,
  mode: Schema.Literals(["read-only", "read-write"]),
  xcconfig: Schema.String,
  account: Schema.NullOr(Schema.String),
  tokenExpiresAt: Schema.NullOr(Schema.Number),
  sourceRoot: Schema.NullOr(Schema.String),
  // Every mapped worktree (before 1.8: the one mapped checkout).
  checkouts: Schema.Array(Schema.String),
  repositories: Schema.Array(Schema.String),
  // Project name → its folder below the checkout root ("" for the root).
  projects: Schema.Record(Schema.String, Schema.String),
  conflicts: Schema.Array(Schema.String),
  unmappable: Schema.Array(Schema.String),
  worktrees: Schema.Array(WorktreeStatus),
  lastBuild: Schema.NullOr(LastBuildStatus),
  localTier: LocalTier,
  // The likely cause when the cache is off or the last build hit little, with its fix.
  diagnosis: Schema.NullOr(Diagnosis),
});
export type StatusReport = typeof StatusReport.Type;

const encodeStatus = Schema.encodeSync(StatusReport);

export const statusJson = (report: StatusReport) => JSON.stringify(encodeStatus(report), null, 2);

// ---- The text

export const dateOf = (time: number) => new Date(time).toLocaleDateString();

export const ago = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
};

export const projectList = (projects: Iterable<readonly [string, string]>) =>
  [...projects].map(([name, dir]) => `${name} (${dir || "."})`).join(", ");

const percentOf = (rate: number) => `${Math.round(rate * 100)}%`;

// A path under the home directory as ~/….
const tilde = (path: string, home: string) =>
  home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

const headLine = (report: StatusReport) =>
  report.running
    ? `Warmbuild ${report.version}: on (${report.mode}), pid ${report.pid}`
    : "Warmbuild: off, builds run without the cache (warmbuild start)";

const accountLine = (report: StatusReport) =>
  report.account !== null && report.tokenExpiresAt !== null
    ? `Account: ${report.account} (token until ${dateOf(report.tokenExpiresAt)})`
    : "Account: not signed in, only this Mac's cache is used (warmbuild login)";

const sourceRootLine = (report: StatusReport) =>
  `Source root: ${SOURCE_ROOT} → ${report.sourceRoot ?? "(no link)"} (for #filePath and the ` +
  "debugger; keys do not depend on it)";

const mappingLines = (report: StatusReport) => [
  ...(report.repositories.length === 0
    ? ["Repositories: none (run warmbuild start in your repository)"]
    : []),
  `Projects: ${projectList(Object.entries(report.projects)) || "none"}`,
  ...(report.conflicts.length
    ? [
        "  not mapped (one name at two places, as many worktrees each): " +
          report.conflicts.join(", "),
      ]
    : []),
  ...report.unmappable.map((path) => `  not mapped (space in the path): ${path}`),
];

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

type LastBuild = NonNullable<StatusReport["lastBuild"]>;

// "network 10, token 3": the reasons that occurred.
const failureReasons = (failed: LastBuild["failedRequests"]) =>
  Object.entries(failed)
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => `${reason} ${count}`)
    .join(", ");

const failedPart = (last: LastBuild) => {
  if (!last.httpFailures) return "";
  const reasons = failureReasons(last.failedRequests);
  return `, failed requests ${last.httpFailures}${reasons ? ` (${reasons})` : ""}`;
};

const WHY_MISS_HINT =
  "  why a target missed: warmbuild why-miss <target> compares it with the CI jobs that built it";

const lastBuildLines = (report: StatusReport) => {
  const last = report.lastBuild;
  if (!last) return ["Last build: none seen yet"];
  const line =
    `Last build (${ago(report.generatedAt - last.endedAt)}), all worktrees: hits ${last.hits} ` +
    `(${last.remoteHits} from Warmbuild, ${last.localHits} local), misses ${last.misses}, hit ` +
    `rate ${percentOf(last.hitRate)}, down ${last.mbDown.toFixed(1)} MB, up ` +
    `${last.mbUp.toFixed(1)} MB${failedPart(last)}`;
  const saved = savedLine(last);
  const lines = saved === undefined ? [line] : [line, `  ${saved}`];
  return last.misses > 0 ? [...lines, WHY_MISS_HINT] : lines;
};

type BuiltWorktree = StatusReport["worktrees"][number] & {
  readonly lastBuild: NonNullable<StatusReport["worktrees"][number]["lastBuild"]>;
};

const isBuilt = (worktree: StatusReport["worktrees"][number]): worktree is BuiltWorktree =>
  worktree.lastBuild !== null;

const worktreeLine = (report: StatusReport, home: string) => (worktree: BuiltWorktree) => {
  const build = worktree.lastBuild;
  const rate = build.hits + build.misses ? percentOf(build.hitRate) : "-";
  return (
    `  ${tilde(worktree.path, home)}: ${ago(report.generatedAt - build.endedAt)}, hits ` +
    `${build.hits}, misses ${build.misses}, hit rate ${rate}`
  );
};

const uncountedLine = (uncounted: number) =>
  `  ${uncounted} worktree${uncounted === 1 ? "" : "s"} without a socket of their own: ` +
  "their builds count only in the total";

const worktreeLines = (report: StatusReport, home: string) => {
  const built = report.worktrees
    .filter(isBuilt)
    .sort((a, b) => b.lastBuild.endedAt - a.lastBuild.endedAt);
  const uncounted = report.worktrees.filter((worktree) => !worktree.counted).length;
  return [
    `Worktrees: ${report.worktrees.length}, ${built.length} built since the cache started`,
    ...built.map(worktreeLine(report, home)),
    ...(uncounted ? [uncountedLine(uncounted)] : []),
  ];
};

const lastGcPart = (report: StatusReport) =>
  report.localTier.lastGcAt === null
    ? "last GC: none yet"
    : `last GC ${ago(report.generatedAt - report.localTier.lastGcAt)}`;

const localTierLine = (report: StatusReport, home: string) => {
  const tier = report.localTier;
  const where = tilde(tier.path, home);
  if (tier.bytes === null || tier.measuredAt === null) {
    const every = `every ${DISK_MEASURE_EVERY_MS / 60_000} min`;
    return `Local tier: ${where}, not measured yet (${every}); ${lastGcPart(report)}`;
  }
  const measured = ago(report.generatedAt - tier.measuredAt);
  return (
    `Local tier: ${gigabytes(tier.bytes)} in ${where} (measured ${measured}); ` +
    lastGcPart(report)
  );
};

// The cap of the last sweep and the disk's free space, with a warning when the disk is low.
const localTierLimitLines = (report: StatusReport) => {
  const tier = report.localTier;
  const cap = tier.maxBytes === null ? [] : [`cap ${formatBytes(tier.maxBytes)}`];
  const free = tier.freeBytes === null ? [] : [`disk ${formatBytes(tier.freeBytes)} free`];
  const limits = [...cap, ...free].join(", ");
  const lines = limits ? [`  ${limits} (warmbuild gc shrinks it now)`] : [];
  if (tier.lowDisk && tier.freeBytes !== null) {
    lines.push(`  warning: ${lowDiskWarning(tier.freeBytes)}`);
  }
  return lines;
};

// The worktrees that cost the most disk are listed by name; the rest in the total.
const LARGEST_WORKTREES = 5;

type MeasuredWorktree = StatusReport["worktrees"][number] & {
  readonly disk: NonNullable<StatusReport["worktrees"][number]["disk"]>;
};

const isMeasured = (worktree: StatusReport["worktrees"][number]): worktree is MeasuredWorktree =>
  worktree.disk !== null;

const worktreeDiskLine = (home: string) => (worktree: MeasuredWorktree) =>
  `  ${tilde(worktree.path, home)}: ${gigabytes(worktree.disk.bytes)}`;

const worktreeCount = (count: number) => `${count} worktree${count === 1 ? "" : "s"}`;

const diskLines = (report: StatusReport, home: string) => {
  const measured = report.worktrees
    .filter(isMeasured)
    .sort((a, b) => b.disk.bytes - a.disk.bytes);
  if (measured.length === 0) return [];
  const total = measured.reduce((sum, worktree) => sum + worktree.disk.bytes, 0);
  const largest = measured.slice(0, LARGEST_WORKTREES);
  const rest = measured.length - largest.length;
  return [
    `Disk per worktree (DerivedData): ${gigabytes(total)} in ${worktreeCount(measured.length)}`,
    ...largest.map(worktreeDiskLine(home)),
    ...(rest > 0 ? [`  and ${rest} more`] : []),
  ];
};

const diagnosisLines = (report: StatusReport) => {
  const diagnosis = report.diagnosis;
  if (!diagnosis) return [];
  return [
    `Why: ${diagnosis.detail}`,
    ...(diagnosis.fix ? [`  fix: ${diagnosis.fix}`] : []),
    "  (warmbuild doctor runs every check)",
  ];
};

// The text `warmbuild status` prints; `home` shortens paths under it to ~/….
export const formatStatus = (report: StatusReport, home: string): ReadonlyArray<string> => [
  headLine(report),
  accountLine(report),
  sourceRootLine(report),
  ...mappingLines(report),
  ...lastBuildLines(report),
  ...worktreeLines(report, home),
  localTierLine(report, home),
  ...localTierLimitLines(report),
  ...diskLines(report, home),
  ...diagnosisLines(report),
];
