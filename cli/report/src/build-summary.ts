import {
  CACHEABLE_RULES,
  CACHING_NOTE,
  classifyNote,
  TARGET_IN,
  type BuildCacheability,
  type CacheabilityReason,
} from "@warmbuild/api/Cacheability";
import {
  Categories,
  MAX_COMPILER_CRASHES,
  type BuildLog,
  type Category,
  type CategoryTime,
  type CompilerCrash,
  type SlowTask,
  type TargetTime,
} from "@warmbuild/api/CiReport";
import { MAX_TYPECHECK_ENTRIES, type TypecheckEntry } from "@warmbuild/api/Typecheck";
import { Array as Arr } from "effect";
import type { ActivityLog } from "@warmbuild/xcode/activity-log";
import { cacheLine, type CachingNote, type LogSection } from "@warmbuild/xcode/activity-log-section";
import { compilerCrashNotes } from "@warmbuild/xcode/compiler-crash";
import { typecheckNotes } from "@warmbuild/xcode/typecheck-notes";
import type { XcresultBuildLog } from "@warmbuild/xcode/xcresult";

// Where a build's time went, from its log: per category, rule and target, the slowest tasks, the
// compilation cache's hits and misses, and why compile tasks could not use it.

// ---- A result bundle's build log (xcresult.ts) as an activity log

type XcresultSection = NonNullable<XcresultBuildLog["subsections"]>[number];

// Xcode counts seconds from 2001-01-01.
const APPLE_EPOCH_SECONDS = 978_307_200;
export const appleToUnixMs = (seconds: number) => (seconds + APPLE_EPOCH_SECONDS) * 1000;

// A signature or head only names the task; command lines can run to many kilobytes.
const FIRST_LINE_CHARS = 2000;
// Caching notes are shown as they are; the rest of the output stays on the runner.
const NOTE_CHARS = 600;

const firstLine = (text: string | undefined) =>
  (text ?? "").split(/\r?\n/, 1)[0]!.slice(0, FIRST_LINE_CHARS).trim();

const outputOf = (section: XcresultSection) =>
  section.commandInvocationDetails?.emittedOutput ?? "";

const sectionCachingNotes = (section: XcresultSection): Array<CachingNote> => {
  const command = section.commandInvocationDetails?.commandDetails ?? section.title ?? "";
  const commandTarget = TARGET_IN.exec(command)?.[1] ?? "";
  return outputOf(section)
    .split(/\r\n|\r|\n/)
    .filter((line) => CACHING_NOTE.test(line))
    .map((message) => ({
      message: message.slice(0, NOTE_CHARS),
      target: TARGET_IN.exec(message)?.[1] ?? commandTarget,
    }));
};

const xcresultAttachments = (section: XcresultSection) =>
  Object.fromEntries(
    (section.attachments ?? [])
      .filter((attachment) => attachment.uniformTypeIdentifier)
      .map((attachment) => [attachment.uniformTypeIdentifier!, attachment.data ?? ""]),
  );

const xcresultTask = (section: XcresultSection): LogSection => {
  const start = (section.startTime ?? 0) - APPLE_EPOCH_SECONDS;
  const output = outputOf(section);
  return {
    depth: 1,
    title: section.title ?? "",
    signature: firstLine(section.commandInvocationDetails?.commandDetails) || (section.title ?? ""),
    start,
    end: start + (section.duration ?? 0),
    head: cacheLine(output) ?? firstLine(output),
    attachments: xcresultAttachments(section),
    typecheck: typecheckNotes(output),
    compilerCrashes: compilerCrashNotes(output),
  };
};

// The same tasks as the .xcactivitylog, from a result bundle: `xcodebuild build` keeps a build log
// only in a result bundle (-resultBundlePath).
export const activityLogFromXcresult = (log: XcresultBuildLog): ActivityLog => {
  const start = (log.startTime ?? 0) - APPLE_EPOCH_SECONDS;
  const sections = log.subsections ?? [];
  return {
    title: log.title ?? "",
    start,
    end: start + (log.duration ?? 0),
    complete: true,
    cachingNotes: sections.flatMap(sectionCachingNotes),
    sections: sections.map(xcresultTask),
  };
};

// ---- Tasks and their categories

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

type CacheResult = "hit" | "miss" | undefined;

const cacheResult = (head: string): CacheResult => {
  if (head === "Cache hit") return "hit";
  if (head === "Cache miss") return "miss";
  return undefined;
};

const isCacheRule = (rule: string) =>
  rule.startsWith("SwiftCaching") || rule.startsWith("ClangCaching") || rule === "ValidateCAS";

// actool run as an external tool counts with the asset catalogs.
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

const TARGET = /\(in target '([^']{1,200})' from project '[^']{0,200}'\)/;
const TITLE_CHARS = 200;
// Names longer than this are cut: report fields hold 300 characters.
const NAME_CHARS = 300;

// A title with every absolute path cut down to its last component.
// Long opaque tokens (cache keys, hashes) become an ellipsis.
const shortTitle = (title: string) =>
  title
    .replace(/(?:\/[^\s/]+)+\/([^\s/]+)/g, "$1")
    .replace(/[A-Za-z0-9_~+=-]{32,}/g, "…")
    .slice(0, TITLE_CHARS);

interface Task {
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

// The task's own wall-clock metrics (µs) when Xcode attached them, else the section's times.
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

const tasksOf = (log: ActivityLog): Array<Task> =>
  log.sections.filter((section) => section.depth === 1).map(taskOf);

// ---- The timeline: what ran when

interface TimelineEvent {
  readonly at: number;
  readonly category: Category;
  // +1 when a task of the category starts, -1 when it ends.
  readonly delta: 1 | -1;
}

const eventsOf = (tasks: ReadonlyArray<Task>): Array<TimelineEvent> =>
  tasks
    .filter((task) => task.ms > 0)
    .flatMap((task): Array<TimelineEvent> => [
      { at: task.start, category: task.category, delta: 1 },
      { at: task.start + task.ms, category: task.category, delta: -1 },
    ])
    // At the same instant, ends before starts: back-to-back tasks do not overlap.
    .sort((a, b) => a.at - b.at || a.delta - b.delta);

class Timeline {
  // Per category: the time any of its tasks ran, the time only its tasks ran, and its share when
  // the time several categories run at once is split between them.
  readonly wall = new Map<Category, number>();
  readonly sole = new Map<Category, number>();
  readonly share = new Map<Category, number>();
  // The time no task ran.
  idle = 0;
  private readonly active = new Map<Category, number>();
  private last: number;

  constructor(from: number) {
    this.last = from;
  }

  apply(event: TimelineEvent) {
    this.advance(event.at);
    this.active.set(event.category, (this.active.get(event.category) ?? 0) + event.delta);
  }

  advance(until: number) {
    const elapsed = Math.max(0, until - this.last);
    if (elapsed > 0) this.spend(elapsed);
    this.last = Math.max(this.last, until);
  }

  private spend(elapsed: number) {
    const running = [...this.active].filter(([, count]) => count > 0).map(([category]) => category);
    if (running.length === 0) this.idle += elapsed;
    for (const category of running) {
      add(this.wall, category, elapsed);
      add(this.share, category, elapsed / running.length);
    }
    if (running.length === 1) add(this.sole, running[0]!, elapsed);
  }
}

const add = <K>(totals: Map<K, number>, key: K, amount: number) => {
  totals.set(key, (totals.get(key) ?? 0) + amount);
};

const timelineOf = (tasks: ReadonlyArray<Task>, from: number, to: number) => {
  const timeline = new Timeline(from);
  for (const event of eventsOf(tasks)) timeline.apply(event);
  timeline.advance(to);
  return timeline;
};

// ---- Cacheability: which compile tasks ran without the cache, per target, and why

interface TargetCacheCounts {
  cacheable: number;
  uncacheable: number;
  misses: number;
  firstCompile: number;
}

const cacheCountsByTarget = (compileTasks: ReadonlyArray<Task>) => {
  const counts = new Map<string, TargetCacheCounts>();
  for (const task of compileTasks) {
    const entry = counts.get(task.target) ?? {
      cacheable: 0,
      uncacheable: 0,
      misses: 0,
      firstCompile: Infinity,
    };
    if (task.cache) entry.cacheable++;
    else entry.uncacheable++;
    if (task.cache === "miss") entry.misses++;
    entry.firstCompile = Math.min(entry.firstCompile, task.start);
    counts.set(task.target, entry);
  }
  return counts;
};

// One reason per target and setting, from the caching notes of targets with uncacheable tasks (or
// of the whole build, when a note names no target).
const reasonsFromNotes = (
  notes: ReadonlyArray<CachingNote>,
  counts: ReadonlyMap<string, TargetCacheCounts>,
) => {
  const reasons = new Map<string, CacheabilityReason>();
  for (const note of notes) {
    const classified = classifyNote(note.message);
    if (!classified) continue;
    const uncacheableTasks = counts.get(note.target)?.uncacheable ?? 0;
    if (note.target && uncacheableTasks === 0) continue;
    const key = `${note.target}\n${classified.what}`;
    if (reasons.has(key)) continue;
    const target = note.target.slice(0, NAME_CHARS);
    reasons.set(key, { ...classified, target, tasks: uncacheableTasks });
  }
  return reasons;
};

const noCacheAtAll = (uncacheable: number): CacheabilityReason => ({
  kind: "setting",
  target: "",
  what: "COMPILATION_CACHE_ENABLE_CACHING",
  fix:
    "No compile task of this build used the compilation cache: it ran without Warmbuild's " +
    "settings. Run the Warmbuild step before xcodebuild in the same job, and don't override " +
    "XCODE_XCCONFIG_FILE.",
  message: "no compile task printed a cache result",
  tasks: uncacheable,
});

// The rest of the build counts as warm with at least this many lookups, most of them hits.
const MIN_WARM_LOOKUPS = 5;
const MIN_WARM_HIT_RATE = 0.8;
const MAX_SCRIPT_TARGETS = 20;
const MAX_CACHEABILITY_TARGETS = 60;
const MAX_CACHEABILITY_REASONS = 40;

const countCache = (tasks: ReadonlyArray<Task>, result: "hit" | "miss") =>
  tasks.filter((task) => task.cache === result).length;

// Targets whose Run Script phase ran before their compile tasks, which all missed, while the rest
// of the build mostly hit: the script changes an input on every build.
const scriptTargetsOf = (
  tasks: ReadonlyArray<Task>,
  compileTasks: ReadonlyArray<Task>,
  counts: ReadonlyMap<string, TargetCacheCounts>,
) => {
  const hits = countCache(compileTasks, "hit");
  const misses = countCache(compileTasks, "miss");
  const restIsWarm = (entry: TargetCacheCounts) => {
    const restHits = hits - (entry.cacheable - entry.misses);
    const restLookups = hits + misses - entry.cacheable;
    return restLookups >= MIN_WARM_LOOKUPS && restHits / restLookups >= MIN_WARM_HIT_RATE;
  };
  const scriptRanFirst = (target: string, entry: TargetCacheCounts) =>
    tasks.some(
      (task) =>
        task.target === target &&
        task.rule === "PhaseScriptExecution" &&
        task.start <= entry.firstCompile,
    );
  return [...counts]
    .filter(([, entry]) => entry.cacheable > 0 && entry.misses === entry.cacheable)
    .filter(([target, entry]) => restIsWarm(entry) && scriptRanFirst(target, entry))
    .map(([target]) => target.slice(0, NAME_CHARS))
    .slice(0, MAX_SCRIPT_TARGETS);
};

const uncacheableTargets = (counts: ReadonlyMap<string, TargetCacheCounts>) =>
  [...counts]
    .filter(([, entry]) => entry.uncacheable > 0)
    .sort((a, b) => b[1].uncacheable - a[1].uncacheable)
    .slice(0, MAX_CACHEABILITY_TARGETS)
    .map(([target, entry]) => ({
      target: target.slice(0, NAME_CHARS),
      cacheable: entry.cacheable,
      uncacheable: entry.uncacheable,
    }));

const cacheabilityOf = (
  tasks: ReadonlyArray<Task>,
  log: ActivityLog,
): { cacheability?: BuildCacheability } => {
  const compileTasks = tasks.filter((task) => task.target && CACHEABLE_RULES.has(task.rule));
  if (compileTasks.length === 0) return {};
  const counts = cacheCountsByTarget(compileTasks);
  const reasons = reasonsFromNotes(log.cachingNotes ?? [], counts);
  const cacheable = compileTasks.filter((task) => task.cache).length;
  const uncacheable = compileTasks.length - cacheable;
  if (cacheable === 0 && reasons.size === 0) reasons.set("", noCacheAtAll(uncacheable));
  const scriptTargets = scriptTargetsOf(tasks, compileTasks, counts);
  return {
    cacheability: {
      cacheable,
      uncacheable,
      targets: uncacheableTargets(counts),
      reasons: [...reasons.values()]
        .sort((a, b) => b.tasks - a.tasks)
        .slice(0, MAX_CACHEABILITY_REASONS),
      ...(scriptTargets.length > 0 ? { scriptTargets } : {}),
    },
  };
};

// ---- The build summary

// Tasks shorter than this are not worth naming as slow.
const SLOW_TASK_MS = 500;
const MAX_SLOW_TASKS = 25;
const MAX_RULES = 40;
const MAX_TARGETS = 60;

const sumMs = (tasks: ReadonlyArray<Task>) => tasks.reduce((total, task) => total + task.ms, 0);

const categoryTimes = (tasks: ReadonlyArray<Task>, timeline: Timeline) => {
  const categories: Record<string, CategoryTime> = {};
  for (const category of Categories) {
    const mine = tasks.filter((task) => task.category === category);
    // The time nothing ran counts as other build work.
    const idle = category === "other" ? timeline.idle : 0;
    categories[category] = {
      tasks: mine.length,
      taskMs: Math.round(sumMs(mine)),
      wallMs: Math.round(timeline.wall.get(category) ?? 0),
      soleMs: Math.round(timeline.sole.get(category) ?? 0),
      shareMs: Math.round((timeline.share.get(category) ?? 0) + idle),
    };
  }
  return categories;
};

const ruleTimes = (tasks: ReadonlyArray<Task>) =>
  Object.entries(Arr.groupBy(tasks, (task) => task.rule))
    .map(([rule, ofRule]) => ({ rule, tasks: ofRule.length, taskMs: Math.round(sumMs(ofRule)) }))
    .sort((a, b) => b.taskMs - a.taskMs)
    .slice(0, MAX_RULES);

const isCompileTime = (task: Task) => task.category === "compile" || task.cache !== undefined;

// Per target, the union of its Swift tasks' run times (they run in parallel).
const swiftWallMs = (tasks: ReadonlyArray<Task>): number => {
  const sorted = [...tasks].sort((a, b) => a.start - b.start);
  let total = 0;
  let from = sorted[0]!.start;
  let to = from + sorted[0]!.ms;
  for (const task of sorted.slice(1)) {
    if (task.start > to) {
      total += to - from;
      from = task.start;
    }
    to = Math.max(to, task.start + task.ms);
  }
  return total + to - from;
};

const isSwiftWork = (task: Task) =>
  task.rule.startsWith("Swift") && task.category !== "cache" && task.ms > 0;

const targetTime = (name: string, ofTarget: ReadonlyArray<Task>): TargetTime => {
  const swift = ofTarget.filter(isSwiftWork);
  return {
    name,
    tasks: ofTarget.length,
    taskMs: Math.round(sumMs(ofTarget)),
    compileMs: Math.round(sumMs(ofTarget.filter(isCompileTime))),
    cacheHits: countCache(ofTarget, "hit"),
    cacheMisses: countCache(ofTarget, "miss"),
    ...(swift.length > 0 ? { swiftWallMs: Math.round(swiftWallMs(swift)) } : {}),
  };
};

const targetTimes = (tasks: ReadonlyArray<Task>) =>
  Object.entries(Arr.groupBy(tasks.filter((task) => task.target), (task) => task.target))
    .map(([name, ofTarget]) => targetTime(name, ofTarget))
    .sort((a, b) => b.taskMs - a.taskMs)
    .slice(0, MAX_TARGETS);

const slowTasksOf = (tasks: ReadonlyArray<Task>): Array<SlowTask> =>
  tasks
    .filter((task) => task.ms >= SLOW_TASK_MS && task.category !== "cache")
    .sort((a, b) => b.ms - a.ms)
    .slice(0, MAX_SLOW_TASKS)
    .map((task) => ({
      rule: task.rule,
      target: task.target,
      item: task.item,
      ms: Math.round(task.ms),
    }));

export const summarizeBuild = (log: ActivityLog): BuildLog => {
  const tasks = tasksOf(log);
  const typecheck = typecheckOf(log);
  const compilerCrashes = compilerCrashesOf(log);
  const from = appleToUnixMs(log.start);
  const to = Math.max(appleToUnixMs(log.end), ...tasks.map((task) => task.start + task.ms));
  const timeline = timelineOf(tasks, from, to);
  return {
    title: shortTitle(log.title) || "Build",
    startedAt: Math.round(from),
    wallMs: Math.round(to - from),
    status: log.complete ? "complete" : "truncated",
    categories: categoryTimes(tasks, timeline),
    rules: ruleTimes(tasks),
    targets: targetTimes(tasks),
    slowTasks: slowTasksOf(tasks),
    cacheHits: countCache(tasks, "hit"),
    cacheMisses: countCache(tasks, "miss"),
    ...(typecheck.length > 0 ? { typecheck } : {}),
    ...(compilerCrashes.length > 0 ? { compilerCrashes } : {}),
    ...cacheabilityOf(tasks, log),
  };
};

// ---- Compiler crashes

// Each place the compiler crashed once (every batch and architecture of a target crashes on the
// same statement), with full paths: typecheck/Collect.ts makes them relative to the checkout.
export const compilerCrashesOf = (log: ActivityLog): Array<CompilerCrash> => {
  const seen = new Map<string, CompilerCrash>();
  for (const section of log.sections) {
    for (const note of section.compilerCrashes ?? []) {
      const key = `${note.path}:${note.line}`;
      const had = seen.get(key);
      seen.set(key, {
        file: note.path,
        line: note.line,
        target: TARGET.exec(section.signature)?.[1] ?? had?.target ?? "",
        hidesDiagnostic: note.hidesDiagnostic || (had?.hidesDiagnostic ?? false),
      });
    }
  }
  return [...seen.values()].slice(0, MAX_COMPILER_CRASHES);
};

// ---- Type-check notes

const errorsFirst = (entry: TypecheckEntry) => (entry.kind === "error" ? 0 : 1);

// A note replaces the one seen for the same place when it took longer, or names the target the
// earlier one did not.
const replaces = (had: TypecheckEntry | undefined, ms: number, target: string) =>
  !had || ms > had.ms || (!had.target && target !== "");

// The type-check notes of every task once (a batch and its per-file tasks can both print them),
// with full paths: typecheck/Collect.ts makes them relative to the checkout before anything leaves
// the machine.
export const typecheckOf = (log: ActivityLog): Array<TypecheckEntry> => {
  const seen = new Map<string, TypecheckEntry>();
  for (const section of log.sections) {
    for (const note of section.typecheck ?? []) {
      const key = `${note.path}:${note.line}:${note.column}:${note.kind}`;
      const had = seen.get(key);
      const target = TARGET.exec(section.signature)?.[1] ?? had?.target ?? "";
      if (!replaces(had, note.ms, target)) continue;
      seen.set(key, {
        file: note.path,
        line: note.line,
        column: note.column,
        kind: note.kind,
        name: note.name.slice(0, NAME_CHARS),
        ms: note.ms,
        target,
      });
    }
  }
  return [...seen.values()]
    .sort((a, b) => errorsFirst(a) - errorsFirst(b) || b.ms - a.ms)
    .slice(0, MAX_TYPECHECK_ENTRIES);
};
