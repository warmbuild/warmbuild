import { formatBytes } from "@warmbuild/cas/local-tier-gc";
import type { Field } from "@warmbuild/core/terminal-output";
import { DISK_MEASURE_EVERY_MS } from "./disk-usage.ts";
import type { StatusReport } from "./status-report.ts";
import { ago, gigabytes, type StatusContext, underHomeAsTilde } from "./status-format.ts";

const LARGEST_WORKTREES_LISTED = 5;

type WorktreeStatus = StatusReport["worktrees"][number];
type MeasuredWorktree = WorktreeStatus & {
  readonly disk: NonNullable<WorktreeStatus["disk"]>;
};

const lastGcPart = (report: StatusReport) =>
  report.localTier.lastGcAt === null
    ? "last GC: none yet"
    : `last GC ${ago(report.generatedAt - report.localTier.lastGcAt)}`;

const localTierLine = ({ report, home }: StatusContext) => {
  const tier = report.localTier;
  const where = underHomeAsTilde(tier.path, home);
  if (tier.bytes === null || tier.measuredAt === null) {
    const every = `every ${DISK_MEASURE_EVERY_MS / 60_000} min`;
    return `${where}, not measured yet (${every}); ${lastGcPart(report)}`;
  }
  const measured = ago(report.generatedAt - tier.measuredAt);
  return `${gigabytes(tier.bytes)} in ${where} (measured ${measured}); ${lastGcPart(report)}`;
};

const localTierLimits = ({ report, style }: StatusContext) => {
  const tier = report.localTier;
  const cap = tier.maxBytes === null ? [] : [`cap ${formatBytes(tier.maxBytes)}`];
  const free = tier.freeBytes === null ? [] : [`disk ${formatBytes(tier.freeBytes)} free`];
  const limits = [...cap, ...free].join(", ");
  return limits ? [style.dim(`${limits} (warmbuild gc shrinks it now)`)] : [];
};

export const localTierField = (context: StatusContext): Field => ({
  label: "Local tier",
  value: [localTierLine(context), ...localTierLimits(context)],
});

const isMeasured = (worktree: WorktreeStatus): worktree is MeasuredWorktree =>
  worktree.disk !== null;

const worktreeDiskLine = (context: StatusContext) => (worktree: MeasuredWorktree) =>
  `${underHomeAsTilde(worktree.path, context.home)}: ` +
  context.style.dim(gigabytes(worktree.disk.bytes));

const worktreeCount = (count: number) => `${count} worktree${count === 1 ? "" : "s"}`;

export const diskFields = (context: StatusContext): ReadonlyArray<Field> => {
  const measured = context.report.worktrees
    .filter(isMeasured)
    .sort((a, b) => b.disk.bytes - a.disk.bytes);
  if (measured.length === 0) return [];
  const total = measured.reduce((sum, worktree) => sum + worktree.disk.bytes, 0);
  const largest = measured.slice(0, LARGEST_WORKTREES_LISTED);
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
