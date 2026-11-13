import type { BuildLog, Category, CategoryTime, SlowTask, TargetTime } from "@warmbuild/api/CiReport";
import { MAX_TYPECHECK_ENTRIES, type TypecheckEntry } from "@warmbuild/api/Typecheck";
import { Categories } from "@warmbuild/api/CiReport";
import { cacheLine, type ActivityLog, type LogSection } from "./ActivityLog.ts";
import { CACHEABLE_RULES, CACHING_NOTE, classifyNote, TARGET_IN, type BuildCacheability, type CacheabilityReason } from "@warmbuild/api/Cacheability";
import { typecheckNotes } from "./typecheck/Notes.ts";

// The build log of a result bundle, as `xcresulttool get log --type build` prints it.
export interface XcresultBuildLog {
  readonly title?: string;
  readonly startTime?: number;
  readonly duration?: number;
  readonly subsections?: ReadonlyArray<{
    readonly title?: string;
    readonly startTime?: number;
    readonly duration?: number;
    readonly commandInvocationDetails?: { readonly commandDetails?: string; readonly emittedOutput?: string };
    readonly attachments?: ReadonlyArray<{ readonly uniformTypeIdentifier?: string; readonly data?: string }>;
  }>;
}

const APPLE_EPOCH_SECONDS = 978_307_200;
export const appleToUnixMs = (seconds: number) => (seconds + APPLE_EPOCH_SECONDS) * 1000;

const firstLine = (text: string | undefined) => (text ?? "").split(/\r?\n/, 1)[0]!.slice(0, 2000).trim();

// The same tasks as the .xcactivitylog, from a result bundle: `xcodebuild build` keeps a build log
// only in a result bundle (-resultBundlePath).
export const activityLogFromXcresult = (log: XcresultBuildLog): ActivityLog => {
  const start = (log.startTime ?? 0) - APPLE_EPOCH_SECONDS;
  return {
    title: log.title ?? "",
    start,
    end: start + (log.duration ?? 0),
    complete: true,
    cachingNotes: (log.subsections ?? []).flatMap((s) =>
      (s.commandInvocationDetails?.emittedOutput ?? "")
        .split(/\r\n|\r|\n/)
        .filter((l) => CACHING_NOTE.test(l))
        .map((message) => ({ message: message.slice(0, 600), target: TARGET_IN.exec(message)?.[1] ?? TARGET_IN.exec(s.commandInvocationDetails?.commandDetails ?? s.title ?? "")?.[1] ?? "" })),
    ),
    sections: (log.subsections ?? []).map((s) => ({
      depth: 1,
      title: s.title ?? "",
      signature: firstLine(s.commandInvocationDetails?.commandDetails) || (s.title ?? ""),
      start: (s.startTime ?? 0) - APPLE_EPOCH_SECONDS,
      end: (s.startTime ?? 0) - APPLE_EPOCH_SECONDS + (s.duration ?? 0),
      head: cacheLine(s.commandInvocationDetails?.emittedOutput ?? "") ?? firstLine(s.commandInvocationDetails?.emittedOutput),
      attachments: Object.fromEntries((s.attachments ?? []).filter((a) => a.uniformTypeIdentifier).map((a) => [a.uniformTypeIdentifier!, a.data ?? ""])),
      typecheck: typecheckNotes(s.commandInvocationDetails?.emittedOutput ?? ""),
    })),
  };
};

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
const LINK = new Set(["Ld", "Libtool", "CreateUniversalBinary", "GenerateDSYMFile", "GenerateTAPI", "CopySwiftLibs"]);
const SCRIPTS = new Set(["PhaseScriptExecution", "RunScript"]);
const ASSETS = /^(CompileAssetCatalog|CompileAssetCatalogVariant|LinkAssetCatalog|CompileStoryboard|LinkStoryboards|CompileXIB|CopyPNGFile|CompileIconComposer|CompileSKAdNetworkIdentifiers)$/;

export const ruleOf = (signature: string) => {
  const first = signature.split(" ", 1)[0]!.replace(/\\?:$/, "");
  return /^[A-Z][A-Za-z]{1,60}$/.test(first) ? first : "Other";
};

const cacheResult = (head: string) => (head === "Cache hit" ? "hit" : head === "Cache miss" ? "miss" : undefined);

export const categoryOf = (rule: string, section: Pick<LogSection, "title" | "signature" | "head">): Category => {
  if (cacheResult(section.head) === "hit") return "cache";
  if (rule.startsWith("SwiftCaching") || rule.startsWith("ClangCaching") || rule === "ValidateCAS") return "cache";
  if (ASSETS.test(rule) || (rule === "ExecuteExternalTool" && /\/actool\b|asset/i.test(`${section.signature} ${section.title}`))) return "assets";
  if (COMPILE.has(rule)) return "compile";
  if (LINK.has(rule)) return "link";
  if (SCRIPTS.has(rule)) return "scripts";
  return "other";
};

const TARGET = /\(in target '([^']{1,200})' from project '[^']{0,200}'\)/;

// A title with every absolute path cut down to its last component.
// Long opaque tokens (cache keys, hashes) become an ellipsis.
const shortTitle = (title: string) =>
  title
    .replace(/(?:\/[^\s/]+)+\/([^\s/]+)/g, "$1")
    .replace(/[A-Za-z0-9_~+=-]{32,}/g, "…")
    .slice(0, 200);

interface Task {
  readonly rule: string;
  readonly category: Category;
  readonly target: string;
  readonly item: string;
  readonly start: number;
  readonly ms: number;
  readonly cache: "hit" | "miss" | undefined;
}

const metricsOf = (s: LogSection): { start: number; ms: number } => {
  const raw = s.attachments["com.apple.dt.ActivityLogSectionAttachment.TaskMetrics"];
  if (raw) {
    try {
      const m = JSON.parse(raw) as { wcStartTime?: number; wcDuration?: number };
      if (typeof m.wcStartTime === "number" && typeof m.wcDuration === "number") {
        return { start: appleToUnixMs(m.wcStartTime / 1e6), ms: m.wcDuration / 1000 };
      }
    } catch {}
  }
  return { start: appleToUnixMs(s.start), ms: Math.max(0, (s.end - s.start) * 1000) };
};

const tasksOf = (log: ActivityLog): Array<Task> =>
  log.sections
    .filter((s) => s.depth === 1)
    .map((s) => {
      const rule = ruleOf(s.signature);
      const { start, ms } = metricsOf(s);
      return {
        rule,
        category: categoryOf(rule, s),
        target: TARGET.exec(s.signature)?.[1] ?? "",
        item: shortTitle(s.title),
        start,
        ms,
        cache: cacheResult(s.head),
      };
    });

// Per category: the time any of its tasks ran, the time only its tasks ran, and its share of the
// build's wall time when the time several categories run at once is split between them.
const timeline = (tasks: ReadonlyArray<Task>, from: number, to: number) => {
  const events: Array<{ at: number; category: Category; delta: 1 | -1 }> = [];
  for (const t of tasks) {
    if (t.ms <= 0) continue;
    events.push({ at: t.start, category: t.category, delta: 1 }, { at: t.start + t.ms, category: t.category, delta: -1 });
  }
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);
  const active = new Map<Category, number>();
  const wall = new Map<Category, number>();
  const sole = new Map<Category, number>();
  const share = new Map<Category, number>();
  let last = from;
  let idle = 0;
  const advance = (until: number) => {
    const dt = Math.max(0, until - last);
    if (dt > 0) {
      const running = [...active].filter(([, n]) => n > 0).map(([c]) => c);
      if (running.length === 0) idle += dt;
      for (const c of running) {
        wall.set(c, (wall.get(c) ?? 0) + dt);
        share.set(c, (share.get(c) ?? 0) + dt / running.length);
      }
      if (running.length === 1) sole.set(running[0]!, (sole.get(running[0]!) ?? 0) + dt);
    }
    last = Math.max(last, until);
  };
  for (const e of events) {
    advance(e.at);
    active.set(e.category, (active.get(e.category) ?? 0) + e.delta);
  }
  advance(to);
  return { wall, sole, share, idle };
};

const round = (n: number) => Math.round(n);

// Which compile tasks ran without the cache, per target, and why (Cacheability.ts).
const cacheabilityOf = (tasks: ReadonlyArray<Task>, log: ActivityLog): { cacheability?: BuildCacheability } => {
  const compile = tasks.filter((t) => t.target && CACHEABLE_RULES.has(t.rule));
  if (compile.length === 0) return {};
  const per = new Map<string, { cacheable: number; uncacheable: number; misses: number; firstCompile: number }>();
  for (const t of compile) {
    const e = per.get(t.target) ?? { cacheable: 0, uncacheable: 0, misses: 0, firstCompile: Infinity };
    if (t.cache) e.cacheable++;
    else e.uncacheable++;
    if (t.cache === "miss") e.misses++;
    e.firstCompile = Math.min(e.firstCompile, t.start);
    per.set(t.target, e);
  }
  const reasons = new Map<string, CacheabilityReason>();
  for (const n of log.cachingNotes ?? []) {
    const c = classifyNote(n.message);
    if (!c) continue;
    const tasksOf = per.get(n.target)?.uncacheable ?? 0;
    if (n.target && tasksOf === 0) continue;
    const key = `${n.target}\n${c.what}`;
    if (!reasons.has(key)) reasons.set(key, { ...c, target: n.target.slice(0, 300), tasks: tasksOf });
  }
  const cacheable = compile.filter((t) => t.cache).length;
  const uncacheable = compile.length - cacheable;
  if (cacheable === 0 && reasons.size === 0)
    reasons.set("", {
      kind: "setting",
      target: "",
      what: "COMPILATION_CACHE_ENABLE_CACHING",
      fix: "No compile task of this build used the compilation cache: it ran without Warmbuild's settings. Run the Warmbuild step before xcodebuild in the same job, and don't override XCODE_XCCONFIG_FILE.",
      message: "no compile task printed a cache result",
      tasks: uncacheable,
    });
  // A Run Script phase of the target ran before its compile tasks, which all missed, while the rest
  // of the build mostly hit.
  const hits = compile.filter((t) => t.cache === "hit").length;
  const misses = compile.filter((t) => t.cache === "miss").length;
  const restWarm = (e: { cacheable: number; misses: number }) => {
    const restHits = hits - (e.cacheable - e.misses);
    const restLookups = hits + misses - e.cacheable;
    return restLookups >= 5 && restHits / restLookups >= 0.8;
  };
  const scriptTargets = [...per]
    .filter(([target, e]) => e.cacheable > 0 && e.misses === e.cacheable && restWarm(e) && tasks.some((t) => t.target === target && t.rule === "PhaseScriptExecution" && t.start <= e.firstCompile))
    .map(([target]) => target.slice(0, 300))
    .slice(0, 20);
  return {
    cacheability: {
      cacheable,
      uncacheable,
      targets: [...per]
        .filter(([, e]) => e.uncacheable > 0)
        .sort((a, b) => b[1].uncacheable - a[1].uncacheable)
        .slice(0, 60)
        .map(([target, e]) => ({ target: target.slice(0, 300), cacheable: e.cacheable, uncacheable: e.uncacheable })),
      reasons: [...reasons.values()].sort((a, b) => b.tasks - a.tasks).slice(0, 40),
      ...(scriptTargets.length ? { scriptTargets } : {}),
    },
  };
};

export const summarizeBuild = (log: ActivityLog): BuildLog => {
  const tasks = tasksOf(log);
  const typecheck = typecheckOf(log);
  const from = appleToUnixMs(log.start);
  const to = Math.max(appleToUnixMs(log.end), ...tasks.map((t) => t.start + t.ms));
  const { wall, sole, share, idle } = timeline(tasks, from, to);

  const categories: Record<string, CategoryTime> = {};
  for (const c of Categories) {
    const mine = tasks.filter((t) => t.category === c);
    categories[c] = {
      tasks: mine.length,
      taskMs: round(mine.reduce((a, t) => a + t.ms, 0)),
      wallMs: round(wall.get(c) ?? 0),
      soleMs: round(sole.get(c) ?? 0),
      shareMs: round((share.get(c) ?? 0) + (c === "other" ? idle : 0)),
    };
  }

  const rules = new Map<string, { tasks: number; taskMs: number }>();
  for (const t of tasks) {
    const r = rules.get(t.rule) ?? { tasks: 0, taskMs: 0 };
    r.tasks++;
    r.taskMs += t.ms;
    rules.set(t.rule, r);
  }

  const targets = new Map<string, { tasks: number; taskMs: number; compileMs: number; cacheHits: number; cacheMisses: number }>();
  for (const t of tasks) {
    if (!t.target) continue;
    const r = targets.get(t.target) ?? { tasks: 0, taskMs: 0, compileMs: 0, cacheHits: 0, cacheMisses: 0 };
    r.tasks++;
    r.taskMs += t.ms;
    if (t.category === "compile" || t.cache) r.compileMs += t.ms;
    if (t.cache === "hit") r.cacheHits++;
    if (t.cache === "miss") r.cacheMisses++;
    targets.set(t.target, r);
  }
  // Per target, the union of its Swift tasks' run times.
  const swiftWall = new Map<string, number>();
  const swiftTasks = tasks.filter((t) => t.target && t.rule.startsWith("Swift") && t.category !== "cache" && t.ms > 0).sort((a, b) => a.start - b.start);
  const byTarget = new Map<string, Array<Task>>();
  for (const t of swiftTasks) byTarget.set(t.target, [...(byTarget.get(t.target) ?? []), t]);
  for (const [target, ts] of byTarget) {
    let total = 0;
    let [from, to] = [ts[0]!.start, ts[0]!.start + ts[0]!.ms];
    for (const t of ts.slice(1)) {
      if (t.start > to) (total += to - from, (from = t.start));
      to = Math.max(to, t.start + t.ms);
    }
    swiftWall.set(target, total + to - from);
  }

  const slowTasks: Array<SlowTask> = [...tasks]
    .filter((t) => t.ms >= 500 && t.category !== "cache")
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 25)
    .map((t) => ({ rule: t.rule, target: t.target, item: t.item, ms: round(t.ms) }));

  return {
    title: shortTitle(log.title) || "Build",
    startedAt: round(from),
    wallMs: round(to - from),
    status: log.complete ? "complete" : "truncated",
    categories,
    rules: [...rules]
      .map(([rule, r]) => ({ rule, tasks: r.tasks, taskMs: round(r.taskMs) }))
      .sort((a, b) => b.taskMs - a.taskMs)
      .slice(0, 40),
    targets: [...targets]
      .map(([name, r]) => ({ name, ...r, taskMs: round(r.taskMs), compileMs: round(r.compileMs), ...(swiftWall.has(name) ? { swiftWallMs: round(swiftWall.get(name)!) } : {}) }) satisfies TargetTime)
      .sort((a, b) => b.taskMs - a.taskMs)
      .slice(0, 60),
    slowTasks,
    cacheHits: tasks.filter((t) => t.cache === "hit").length,
    cacheMisses: tasks.filter((t) => t.cache === "miss").length,
    ...(typecheck.length ? { typecheck } : {}),
    ...cacheabilityOf(tasks, log),
  };
};

// The type-check notes of every task once (a batch and its per-file tasks can both print them),
// with full paths: Report.ts makes them relative to the checkout before anything leaves the machine.
export const typecheckOf = (log: ActivityLog): Array<TypecheckEntry> => {
  const seen = new Map<string, TypecheckEntry>();
  for (const s of log.sections) {
    for (const n of s.typecheck ?? []) {
      const k = `${n.path}:${n.line}:${n.column}:${n.kind}`;
      const had = seen.get(k);
      const target = TARGET.exec(s.signature)?.[1] ?? had?.target ?? "";
      if (!had || n.ms > had.ms || (!had.target && target)) seen.set(k, { file: n.path, line: n.line, column: n.column, kind: n.kind, name: n.name.slice(0, 300), ms: n.ms, target });
    }
  }
  return [...seen.values()]
    .sort((a, b) => (a.kind === "error" ? 0 : 1) - (b.kind === "error" ? 0 : 1) || b.ms - a.ms)
    .slice(0, MAX_TYPECHECK_ENTRIES);
};
