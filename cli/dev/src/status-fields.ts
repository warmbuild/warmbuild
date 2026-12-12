import { SOURCE_ROOT } from "@warmbuild/xcode/flags";
import { savedLine } from "@warmbuild/core/saved-line";
import type { Field, Style } from "@warmbuild/core/terminal-output";
import type { StatusReport } from "./status-report.ts";
import { ago, dateOf, percentOf, type StatusContext, underHomeAsTilde } from "./status-format.ts";

type LastBuild = NonNullable<StatusReport["lastBuild"]>;
type WorktreeStatus = StatusReport["worktrees"][number];
type BuiltWorktree = WorktreeStatus & {
  readonly lastBuild: NonNullable<WorktreeStatus["lastBuild"]>;
};

const WHY_MISS_HINT =
  "why a target missed: warmbuild why-miss <target> compares it with the CI jobs that built it";

const NO_BUILD_HINT =
  "built since warmbuild start? warmbuild doctor checks that Xcode and xcodebuild reach the cache";

export const accountField = ({ report, style }: StatusContext): Field => ({
  label: "Account",
  value:
    report.account !== null && report.tokenExpiresAt !== null
      ? `${report.account} ${style.dim(`(token until ${dateOf(report.tokenExpiresAt)})`)}`
      : "not signed in, only this Mac's cache is used (warmbuild login)",
});

export const sourceRootField = ({ report, style }: StatusContext): Field => ({
  label: "Source root",
  value: [
    `${SOURCE_ROOT} → ${report.sourceRoot ?? "(no link)"}`,
    style.dim("for #filePath and the debugger; keys do not depend on it"),
  ],
});

export const repositoriesFields = ({ report }: StatusContext): ReadonlyArray<Field> =>
  report.repositories.length === 0
    ? [{ label: "Repositories", value: "none (run warmbuild start in your repository)" }]
    : [];

export const projectLines = (projects: Iterable<readonly [string, string]>, style: Style) =>
  [...projects].map(([name, dir]) => `${name} ${style.dim(`(${dir || "."})`)}`);

const notMappedLines = ({ report, style }: StatusContext) => [
  ...(report.conflicts.length
    ? [
        style.warn("not mapped (one name at two places, as many worktrees each): ") +
          report.conflicts.join(", "),
      ]
    : []),
  ...report.unmappable.map((path) => `${style.warn("not mapped (space in the path):")} ${path}`),
];

export const projectsField = (context: StatusContext): Field => {
  const projects = projectLines(Object.entries(context.report.projects), context.style);
  return {
    label: "Projects",
    value: [...(projects.length ? projects : ["none"]), ...notMappedLines(context)],
  };
};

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

export const lastBuildFields = ({ report, style }: StatusContext): ReadonlyArray<Field> => {
  const last = report.lastBuild;
  if (!last) {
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

const isBuilt = (worktree: WorktreeStatus): worktree is BuiltWorktree =>
  worktree.lastBuild !== null;

const worktreeLine = (context: StatusContext) => (worktree: BuiltWorktree) => {
  const { report, home, style } = context;
  const build = worktree.lastBuild;
  const rate = build.hits + build.misses ? percentOf(build.hitRate) : "-";
  const details =
    `${ago(report.generatedAt - build.endedAt)}, hits ${build.hits}, misses ${build.misses}, ` +
    `hit rate ${rate}`;
  return `${underHomeAsTilde(worktree.path, home)}: ${style.dim(details)}`;
};

const uncountedLine = (uncounted: number) =>
  `${uncounted} worktree${uncounted === 1 ? "" : "s"} without a socket of their own: ` +
  "their builds count only in the total";

export const worktreesField = (context: StatusContext): Field => {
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
