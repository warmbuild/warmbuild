import { Schema } from "effect";
import { lowDiskWarning } from "@warmbuild/cas/local-tier/gc";
import { fixParts } from "../doctor/report.ts";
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
} from "@warmbuild/core/terminal/output";
import {
  accountField,
  lastBuildFields,
  projectsField,
  repositoriesFields,
  sourceRootField,
  worktreesField,
} from "./fields.ts";
import { diskFields, localTierField } from "./disk-fields.ts";
import type { StatusContext } from "./format.ts";
import { PrewarmStatus } from "../prewarm/status.ts";
import { prewarmLines } from "../prewarm/lines.ts";

// `--json` is a stable interface for scripts and coding agents: fields may be added, but renaming,
// removing or changing the meaning of one raises this version.
export const STATUS_SCHEMA_VERSION = 1;

const HitCounts = {
  startedAt: Schema.Number,
  endedAt: Schema.Number,
  hits: Schema.Number,
  misses: Schema.Number,
  hitRate: Schema.Number,
};

const WorktreeStatus = Schema.Struct({
  path: Schema.String,
  counted: Schema.Boolean,
  lastBuild: Schema.NullOr(Schema.Struct(HitCounts)),
  disk: Schema.NullOr(
    Schema.Struct({ bytes: Schema.Number, derivedData: Schema.Array(Schema.String) }),
  ),
});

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
  estimatedSavedMs: Schema.NullOr(Schema.Number),
});

const LocalTier = Schema.Struct({
  path: Schema.String,
  bytes: Schema.NullOr(Schema.Number),
  measuredAt: Schema.NullOr(Schema.Number),
  lastGcAt: Schema.NullOr(Schema.Number),
  maxBytes: Schema.NullOr(Schema.Number),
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
  generatedAt: Schema.Number,
  running: Schema.Boolean,
  server: Schema.Literals(["answers", "slow", "starting", "off"]),
  pid: Schema.NullOr(Schema.Number),
  version: Schema.String,
  mode: Schema.Literals(["read-only", "read-write"]),
  xcconfig: Schema.String,
  account: Schema.NullOr(Schema.String),
  tokenExpiresAt: Schema.NullOr(Schema.Number),
  sourceRoot: Schema.NullOr(Schema.String),
  checkouts: Schema.Array(Schema.String),
  repositories: Schema.Array(Schema.String),
  projects: Schema.Record(Schema.String, Schema.String),
  conflicts: Schema.Array(Schema.String),
  unmappable: Schema.Array(Schema.String),
  worktrees: Schema.Array(WorktreeStatus),
  lastBuild: Schema.NullOr(LastBuildStatus),
  localTier: LocalTier,
  diagnosis: Schema.NullOr(Diagnosis),
  prewarm: Schema.NullOr(PrewarmStatus),
});
export type StatusReport = typeof StatusReport.Type;

const encodeStatus = Schema.encodeSync(StatusReport);

export const statusJson = (report: StatusReport) => JSON.stringify(encodeStatus(report), null, 2);

const SLOW_NOTE = ", slow to answer (this Mac is busy)";

const DOCTOR_HINT = "(warmbuild doctor runs every check)";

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

const lowDiskNotices = ({ report }: StatusContext): ReadonlyArray<Notice> => {
  const tier = report.localTier;
  if (!tier.lowDisk || tier.freeBytes === null) return [];
  return [{ mark: "warn", text: `warning: ${lowDiskWarning(tier.freeBytes)}` }];
};

const diagnosisNotices = ({ report }: StatusContext): ReadonlyArray<Notice> => {
  const diagnosis = report.diagnosis;
  if (!diagnosis) return [];
  const notice: Notice = { mark: "warn", text: `Why: ${diagnosis.detail}` };
  return [diagnosis.fix ? { ...notice, ...fixParts(diagnosis.fix) } : notice];
};

const doctorHint = ({ report, style }: StatusContext) =>
  report.diagnosis ? [`${NOTICE_TEXT_INDENT}${style.dim(DOCTOR_HINT)}`] : [];

const prewarmFields = ({ report, home, style }: StatusContext): ReadonlyArray<Field> => {
  if (!report.prewarm) return [];
  const context = { now: report.generatedAt, home, style };
  return [{ label: "Prewarm", value: prewarmLines(report.prewarm, context) }];
};

const statusFields = (context: StatusContext): ReadonlyArray<Field> => [
  accountField(context),
  sourceRootField(context),
  ...repositoriesFields(context),
  projectsField(context),
  ...lastBuildFields(context),
  worktreesField(context),
  localTierField(context),
  ...diskFields(context),
  ...prewarmFields(context),
];

const noticeBlock = (style: Style, notices: ReadonlyArray<Notice>) =>
  notices.length ? ["", ...noticesLines(style, notices)] : [];

export const formatStatus = (
  report: StatusReport,
  home: string,
  style: Style = plainStyle,
): ReadonlyArray<string> => {
  const context: StatusContext = { report, home, style };
  const notices = [...lowDiskNotices(context), ...diagnosisNotices(context)];
  return [
    headerLine(style, headerOf(report)),
    "",
    ...fieldLines(style, statusFields(context)),
    ...noticeBlock(style, notices),
    ...doctorHint(context),
  ];
};
