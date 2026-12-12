import {
  CACHEABLE_RULES,
  classifyNote,
  type BuildCacheability,
  type CacheabilityReason,
} from "@warmbuild/api/ci-report/cacheability";
import type { ActivityLog } from "@warmbuild/xcode/activity-log";
import type { CachingNote } from "@warmbuild/xcode/activity-log-section";
import { countCache, REPORT_FIELD_CHARS, type Task } from "./tasks.ts";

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
const reasonPerTargetAndSetting = (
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
    const target = note.target.slice(0, REPORT_FIELD_CHARS);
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

const MIN_WARM_LOOKUPS = 5;
const MIN_WARM_HIT_RATE = 0.8;
const MAX_SCRIPT_TARGETS = 20;
const MAX_CACHEABILITY_TARGETS = 60;
const MAX_CACHEABILITY_REASONS = 40;

const targetsWhoseScriptChangesAnInputEveryBuild = (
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
    .map(([target]) => target.slice(0, REPORT_FIELD_CHARS))
    .slice(0, MAX_SCRIPT_TARGETS);
};

const uncacheableTargets = (counts: ReadonlyMap<string, TargetCacheCounts>) =>
  [...counts]
    .filter(([, entry]) => entry.uncacheable > 0)
    .sort((a, b) => b[1].uncacheable - a[1].uncacheable)
    .slice(0, MAX_CACHEABILITY_TARGETS)
    .map(([target, entry]) => ({
      target: target.slice(0, REPORT_FIELD_CHARS),
      cacheable: entry.cacheable,
      uncacheable: entry.uncacheable,
    }));

export const cacheabilityOf = (
  tasks: ReadonlyArray<Task>,
  log: ActivityLog,
): { cacheability?: BuildCacheability } => {
  const compileTasks = tasks.filter((task) => task.target && CACHEABLE_RULES.has(task.rule));
  if (compileTasks.length === 0) return {};
  const counts = cacheCountsByTarget(compileTasks);
  const reasons = reasonPerTargetAndSetting(log.cachingNotes ?? [], counts);
  const cacheable = compileTasks.filter((task) => task.cache).length;
  const uncacheable = compileTasks.length - cacheable;
  if (cacheable === 0 && reasons.size === 0) reasons.set("", noCacheAtAll(uncacheable));
  const scriptTargets = targetsWhoseScriptChangesAnInputEveryBuild(tasks, compileTasks, counts);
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
