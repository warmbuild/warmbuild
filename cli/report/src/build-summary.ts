import {
  Categories,
  type BuildLog,
  type CategoryTime,
  type SlowTask,
  type TargetTime,
} from "@warmbuild/api/ci-report";
import { Array as Arr } from "effect";
import type { ActivityLog } from "@warmbuild/xcode/activity-log";
import { appleToUnixMs } from "./apple-epoch.ts";
import { cacheabilityOf } from "./build-cacheability.ts";
import { compilerCrashesOf, typecheckOf } from "./build-compiler-notes.ts";
import { countCache, shortTitle, sumMs, type Task, tasksOf } from "./build-tasks.ts";
import { type Timeline, timelineOf } from "./build-timeline.ts";

const SLOW_TASK_MS = 500;
const MAX_SLOW_TASKS = 25;
const MAX_RULES = 40;
const MAX_TARGETS = 60;

const categoryTimes = (tasks: ReadonlyArray<Task>, timeline: Timeline) => {
  const categories: Record<string, CategoryTime> = {};
  for (const category of Categories) {
    const mine = tasks.filter((task) => task.category === category);
    const idleCountsAsOtherBuildWork = category === "other" ? timeline.idle : 0;
    categories[category] = {
      tasks: mine.length,
      taskMs: Math.round(sumMs(mine)),
      wallMs: Math.round(timeline.wall.get(category) ?? 0),
      soleMs: Math.round(timeline.sole.get(category) ?? 0),
      shareMs: Math.round((timeline.share.get(category) ?? 0) + idleCountsAsOtherBuildWork),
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

const unionOfRunTimesMs = (tasks: ReadonlyArray<Task>): number => {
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
    ...(swift.length > 0 ? { swiftWallMs: Math.round(unionOfRunTimesMs(swift)) } : {}),
  };
};

const targetTimes = (tasks: ReadonlyArray<Task>) =>
  Object.entries(
    Arr.groupBy(
      tasks.filter((task) => task.target),
      (task) => task.target,
    ),
  )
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
