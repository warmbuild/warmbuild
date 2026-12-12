import { Schema } from "effect";
import { DISK_MEASURE_EVERY_MS } from "./disk-usage.ts";
import { SOURCE_ROOT } from "@warmbuild/xcode/flags";
import { formatBytes, lowDiskWarning } from "@warmbuild/cas/local-tier-gc";
import { fixParts } from "./doctor.ts";
import { savedLine } from "@warmbuild/core/saved-line";
import {
  type Field,
  fieldLines,
  type Header,
  headerLine,
  type Notice,
  NOTICE_TEXT_INDENT,
  noticesLines,
  plainStyle,
  type Style,
} from "@warmbuild/core/terminal-output";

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
  // The cache serves builds: the daemon runs and the xcconfig points at its server, which answers
  // or (on a busy Mac) is slow to.
  running: Schema.Boolean,
  // "answers", "slow" (running, but it did not answer within 2 s), "starting" (the daemon has not
  // pointed builds at its server yet) or "off".
  server: Schema.Literals(["answers", "slow", "starting", "off"]),
  // The daemon's pid (from its pid file, or from launchd while it boots); null when off.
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

const percentOf = (rate: number) => `${Math.round(rate * 100)}%`;

// A path under the home directory as ~/….
const tilde = (path: string, home: string) =>
  home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

// What one part of the text needs: the report, the home directory and the style.
interface Context {
  readonly report: StatusReport;
  readonly home: string;
  readonly style: Style;
}

const SLOW_NOTE = ", slow to answer (this Mac is busy)";

const headerOf = (report: StatusReport): Header => {
  if (report.running) {
    const slow = report.server === "slow" ? SLOW_NOTE : "";
    return {
      state: "on",
      title: `Warmbuild ${report.version}:`,
      rest: ` (${report.mode}), pid ${report.pid}${slow}`,
    };
  }
  if (report.server === "starting") {
    return {
      state: "off",
      title: "Warmbuild:",
      rest: `, starting (pid ${report.pid}); builds run without the cache until it serves`,
    };
  }
  return {
    state: "off",
    title: "Warmbuild:",
    rest: ", builds run without the cache (warmbuild start)",
  };
};

const accountField = ({ report, style }: Context): Field => ({
  label: "Account",
  value:
    report.account !== null && report.tokenExpiresAt !== null
      ? `${report.account} ${style.dim(`(token until ${dateOf(report.tokenExpiresAt)})`)}`
      : "not signed in, only this Mac's cache is used (warmbuild login)",
});

const sourceRootField = ({ report, style }: Context): Field => ({
  label: "Source root",
  value: [
    `${SOURCE_ROOT} → ${report.sourceRoot ?? "(no link)"}`,
    style.dim("for #filePath and the debugger; keys do not depend on it"),
  ],
});

const repositoriesFields = ({ report }: Context): ReadonlyArray<Field> =>
  report.repositories.length === 0
    ? [{ label: "Repositories", value: "none (run warmbuild start in your repository)" }]
    : [];

// "App (ios)", one project per line.
export const projectLines = (projects: Iterable<readonly [string, string]>, style: Style) =>
  [...projects].map(([name, dir]) => `${name} ${style.dim(`(${dir || "."})`)}`);

const notMappedLines = ({ report, style }: Context) => [
  ...(report.conflicts.length
    ? [
        style.warn("not mapped (one name at two places, as many worktrees each): ") +
          report.conflicts.join(", "),
      ]
    : []),
  ...report.unmappable.map((path) => `${style.warn("not mapped (space in the path):")} ${path}`),
];

const projectsField = (context: Context): Field => {
  const projects = projectLines(Object.entries(context.report.projects), context.style);
  return {
    label: "Projects",
    value: [...(projects.length ? projects : ["none"]), ...notMappedLines(context)],
  };
};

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
  "why a target missed: warmbuild why-miss <target> compares it with the CI jobs that built it";

const NO_BUILD_HINT =
  "built since warmbuild start? warmbuild doctor checks that Xcode and xcodebuild reach the cache";

const lastBuildFields = ({ report, style }: Context): ReadonlyArray<Field> => {
  const last = report.lastBuild;
  if (!last) {
    // A build only counts once it asks the server: one that never reached it is not seen at all.
    return [{ label: "Last build", value: ["none seen yet", style.dim(NO_BUILD_HINT)] }];
  }
  const counts =
    `hits ${last.hits} (${last.remoteHits} from Warmbuild, ${last.localHits} local), misses ` +
    `${last.misses}, hit rate ${percentOf(last.hitRate)}`;
  const transfer =
    `down ${last.mbDown.toFixed(1)} MB, up ${last.mbUp.toFixed(1)} MB` + failedPart(last);
  const build: Field = {
    label: "Last build",
    value: [`${ago(report.generatedAt - last.endedAt)}, all worktrees`, counts, transfer],
  };
  const saved = savedLine(last, style);
  if (saved === undefined) return [build];
  const hint = last.misses > 0 ? [style.dim(WHY_MISS_HINT)] : [];
  return [build, { label: "Saved", value: [saved, ...hint] }];
};

type BuiltWorktree = StatusReport["worktrees"][number] & {
  readonly lastBuild: NonNullable<StatusReport["worktrees"][number]["lastBuild"]>;
};

const isBuilt = (worktree: StatusReport["worktrees"][number]): worktree is BuiltWorktree =>
  worktree.lastBuild !== null;

const worktreeLine = (context: Context) => (worktree: BuiltWorktree) => {
  const { report, home, style } = context;
  const build = worktree.lastBuild;
  const rate = build.hits + build.misses ? percentOf(build.hitRate) : "-";
  const details =
    `${ago(report.generatedAt - build.endedAt)}, hits ${build.hits}, misses ${build.misses}, ` +
    `hit rate ${rate}`;
  return `${tilde(worktree.path, home)}: ${style.dim(details)}`;
};

const uncountedLine = (uncounted: number) =>
  `${uncounted} worktree${uncounted === 1 ? "" : "s"} without a socket of their own: ` +
  "their builds count only in the total";

const worktreesField = (context: Context): Field => {
  const { report, style } = context;
  const built = report.worktrees
    .filter(isBuilt)
    .sort((a, b) => b.lastBuild.endedAt - a.lastBuild.endedAt);
  const uncounted = report.worktrees.filter((worktree) => !worktree.counted).length;
  return {
    label: "Worktrees",
    value: [
      `${report.worktrees.length}, ${built.length} built since the cache started`,
      ...built.map(worktreeLine(context)),
      ...(uncounted ? [style.dim(uncountedLine(uncounted))] : []),
    ],
  };
};

const lastGcPart = (report: StatusReport) =>
  report.localTier.lastGcAt === null
    ? "last GC: none yet"
    : `last GC ${ago(report.generatedAt - report.localTier.lastGcAt)}`;

const localTierLine = ({ report, home }: Context) => {
  const tier = report.localTier;
  const where = tilde(tier.path, home);
  if (tier.bytes === null || tier.measuredAt === null) {
    const every = `every ${DISK_MEASURE_EVERY_MS / 60_000} min`;
    return `${where}, not measured yet (${every}); ${lastGcPart(report)}`;
  }
  const measured = ago(report.generatedAt - tier.measuredAt);
  return `${gigabytes(tier.bytes)} in ${where} (measured ${measured}); ${lastGcPart(report)}`;
};

// The cap of the last sweep and the disk's free space.
const localTierLimits = ({ report, style }: Context) => {
  const tier = report.localTier;
  const cap = tier.maxBytes === null ? [] : [`cap ${formatBytes(tier.maxBytes)}`];
  const free = tier.freeBytes === null ? [] : [`disk ${formatBytes(tier.freeBytes)} free`];
  const limits = [...cap, ...free].join(", ");
  return limits ? [style.dim(`${limits} (warmbuild gc shrinks it now)`)] : [];
};

const localTierField = (context: Context): Field => ({
  label: "Local tier",
  value: [localTierLine(context), ...localTierLimits(context)],
});

// The worktrees that cost the most disk are listed by name; the rest in the total.
const LARGEST_WORKTREES = 5;

type MeasuredWorktree = StatusReport["worktrees"][number] & {
  readonly disk: NonNullable<StatusReport["worktrees"][number]["disk"]>;
};

const isMeasured = (worktree: StatusReport["worktrees"][number]): worktree is MeasuredWorktree =>
  worktree.disk !== null;

const worktreeDiskLine = (context: Context) => (worktree: MeasuredWorktree) =>
  `${tilde(worktree.path, context.home)}: ${context.style.dim(gigabytes(worktree.disk.bytes))}`;

const worktreeCount = (count: number) => `${count} worktree${count === 1 ? "" : "s"}`;

const diskFields = (context: Context): ReadonlyArray<Field> => {
  const measured = context.report.worktrees
    .filter(isMeasured)
    .sort((a, b) => b.disk.bytes - a.disk.bytes);
  if (measured.length === 0) return [];
  const total = measured.reduce((sum, worktree) => sum + worktree.disk.bytes, 0);
  const largest = measured.slice(0, LARGEST_WORKTREES);
  const rest = measured.length - largest.length;
  const field: Field = {
    label: "DerivedData",
    value: [
      `${gigabytes(total)} in ${worktreeCount(measured.length)}`,
      ...largest.map(worktreeDiskLine(context)),
      ...(rest > 0 ? [context.style.dim(`and ${rest} more`)] : []),
    ],
  };
  return [field];
};

const lowDiskNotices = ({ report }: Context): ReadonlyArray<Notice> => {
  const tier = report.localTier;
  if (!tier.lowDisk || tier.freeBytes === null) return [];
  return [{ mark: "warn", text: `warning: ${lowDiskWarning(tier.freeBytes)}` }];
};

const diagnosisNotices = ({ report }: Context): ReadonlyArray<Notice> => {
  const diagnosis = report.diagnosis;
  if (!diagnosis) return [];
  const notice: Notice = { mark: "warn", text: `Why: ${diagnosis.detail}` };
  return [diagnosis.fix ? { ...notice, ...fixParts(diagnosis.fix) } : notice];
};

const DOCTOR_HINT = "(warmbuild doctor runs every check)";

const doctorHint = ({ report, style }: Context) =>
  report.diagnosis ? [`${NOTICE_TEXT_INDENT}${style.dim(DOCTOR_HINT)}`] : [];

const statusFields = (context: Context): ReadonlyArray<Field> => [
  accountField(context),
  sourceRootField(context),
  ...repositoriesFields(context),
  projectsField(context),
  ...lastBuildFields(context),
  worktreesField(context),
  localTierField(context),
  ...diskFields(context),
];

const noticeBlock = (style: Style, notices: ReadonlyArray<Notice>) =>
  notices.length ? ["", ...noticesLines(style, notices)] : [];

// The text `warmbuild status` prints; `home` shortens paths under it to ~/….
export const formatStatus = (
  report: StatusReport,
  home: string,
  style: Style = plainStyle,
): ReadonlyArray<string> => {
  const context: Context = { report, home, style };
  const notices = [...lowDiskNotices(context), ...diagnosisNotices(context)];
  return [
    headerLine(style, headerOf(report)),
    "",
    ...fieldLines(style, statusFields(context)),
    ...noticeBlock(style, notices),
    ...doctorHint(context),
  ];
};
