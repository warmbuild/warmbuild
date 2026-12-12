import type { Category } from "@warmbuild/api/ci-report/ci-report";
import type { ActivityLog } from "@warmbuild/xcode/activity-log";
import type { LogSection } from "@warmbuild/xcode/activity-log-section";
import { appleToUnixMs } from "./apple-epoch.ts";

const COMPILE = new Set([
  "SwiftCompile",
  "SwiftEmitModule",
  "CompileC",
  "PrecompileModule",
  "ScanDependencies",
  "SwiftDriver",
  "SwiftDriverJobDiscovery",
  "SwiftMergeGeneratedHeaders",
  "SwiftGeneratePch",
  "SwiftExplicitDependencyGeneratePcm",
  "SwiftExplicitDependencyCompileModuleFromInterface",
  "CompileMetalFile",
  "MetalLink",
  "CompileSwiftSources",
]);
const LINK = new Set([
  "Ld",
  "Libtool",
  "CreateUniversalBinary",
  "GenerateDSYMFile",
  "GenerateTAPI",
  "CopySwiftLibs",
]);
const SCRIPTS = new Set(["PhaseScriptExecution", "RunScript"]);
const ASSETS = new RegExp(
  "^(CompileAssetCatalog|CompileAssetCatalogVariant|LinkAssetCatalog|CompileStoryboard|" +
    "LinkStoryboards|CompileXIB|CopyPNGFile|CompileIconComposer|CompileSKAdNetworkIdentifiers)$",
);

export const ruleOf = (signature: string) => {
  const first = signature.split(" ", 1)[0]!.replace(/\\?:$/, "");
  return /^[A-Z][A-Za-z]{1,60}$/.test(first) ? first : "Other";
};

export type CacheResult = "hit" | "miss" | undefined;

const cacheResult = (head: string): CacheResult => {
  if (head === "Cache hit") return "hit";
  if (head === "Cache miss") return "miss";
  return undefined;
};

const isCacheRule = (rule: string) =>
  rule.startsWith("SwiftCaching") || rule.startsWith("ClangCaching") || rule === "ValidateCAS";

const isAssetTask = (rule: string, section: Pick<LogSection, "title" | "signature">) =>
  ASSETS.test(rule) ||
  (rule === "ExecuteExternalTool" &&
    /\/actool\b|asset/i.test(`${section.signature} ${section.title}`));

export const categoryOf = (
  rule: string,
  section: Pick<LogSection, "title" | "signature" | "head">,
): Category => {
  if (cacheResult(section.head) === "hit") return "cache";
  if (isCacheRule(rule)) return "cache";
  if (isAssetTask(rule, section)) return "assets";
  if (COMPILE.has(rule)) return "compile";
  if (LINK.has(rule)) return "link";
  if (SCRIPTS.has(rule)) return "scripts";
  return "other";
};

export const TARGET = /\(in target '([^']{1,200})' from project '[^']{0,200}'\)/;
const TITLE_CHARS = 200;
export const REPORT_FIELD_CHARS = 300;

export const shortTitle = (title: string) =>
  title
    .replace(/(?:\/[^\s/]+)+\/([^\s/]+)/g, "$1")
    .replace(/[A-Za-z0-9_~+=-]{32,}/g, "…")
    .slice(0, TITLE_CHARS);

export interface Task {
  readonly rule: string;
  readonly category: Category;
  readonly target: string;
  readonly item: string;
  readonly start: number;
  readonly ms: number;
  readonly cache: CacheResult;
}

const TASK_METRICS = "com.apple.dt.ActivityLogSectionAttachment.TaskMetrics";

interface TaskMetrics {
  readonly wcStartTime?: number;
  readonly wcDuration?: number;
}

const parseMetrics = (raw: string | undefined): TaskMetrics | undefined => {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as TaskMetrics;
  } catch {
    return undefined;
  }
};

const timingOf = (section: LogSection): { start: number; ms: number } => {
  const metrics = parseMetrics(section.attachments[TASK_METRICS]);
  if (typeof metrics?.wcStartTime === "number" && typeof metrics.wcDuration === "number") {
    return { start: appleToUnixMs(metrics.wcStartTime / 1e6), ms: metrics.wcDuration / 1000 };
  }
  const ms = Math.max(0, (section.end - section.start) * 1000);
  return { start: appleToUnixMs(section.start), ms };
};

const taskOf = (section: LogSection): Task => {
  const rule = ruleOf(section.signature);
  const { start, ms } = timingOf(section);
  return {
    rule,
    category: categoryOf(rule, section),
    target: TARGET.exec(section.signature)?.[1] ?? "",
    item: shortTitle(section.title),
    start,
    ms,
    cache: cacheResult(section.head),
  };
};

export const tasksOf = (log: ActivityLog): Array<Task> =>
  log.sections.filter((section) => section.depth === 1).map(taskOf);

export const countCache = (tasks: ReadonlyArray<Task>, result: "hit" | "miss") =>
  tasks.filter((task) => task.cache === result).length;

export const sumMs = (tasks: ReadonlyArray<Task>) =>
  tasks.reduce((total, task) => total + task.ms, 0);
