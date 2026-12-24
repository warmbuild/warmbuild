import type { Style } from "@warmbuild/core/terminal/output";
import { ago, underHomeAsTilde } from "../status/format.ts";
import { commandText } from "./registry.ts";
import type { PrewarmRun } from "./results.ts";
import type { PrewarmProjectStatus, PrewarmStatus } from "./status.ts";

const SHORT_SHA_LENGTH = 8;

export interface LinesContext {
  readonly now: number;
  readonly home: string;
  readonly style: Style;
}

const shortSha = (sha: string) => sha.slice(0, SHORT_SHA_LENGTH);

export const durationText = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds} s`;
  return `${Math.round(seconds / 60)} min`;
};

const dayName = (date: Date, now: number) => {
  const today = new Date(now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return "today";
  if (date.toDateString() === tomorrow.toDateString()) return "tomorrow";
  return date.toLocaleDateString();
};

const timeText = (time: number, now: number) => {
  const date = new Date(time);
  const clock = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `${dayName(date, now)} ${clock}`;
};

const scheduleLine = (status: PrewarmStatus, context: LinesContext) =>
  status.inWindow
    ? `daily ${status.window} when the Mac is idle; in the window now`
    : `daily ${status.window} when the Mac is idle; next ${timeText(status.nextWindowAt, context.now)}`;

const runningLines = (status: PrewarmStatus, context: LinesContext) => {
  const running = status.running;
  if (!running) return [];
  const where = underHomeAsTilde(running.checkout, context.home);
  const since = durationText(context.now - running.startedAt);
  return [`running ${where} for ${since} (pid ${running.pid})`];
};

const heldBackLines = (status: PrewarmStatus, context: LinesContext) => {
  const heldBack = status.heldBack;
  if (!heldBack || status.running) return [];
  return [context.style.warn(`waiting (${ago(context.now - heldBack.at)}): ${heldBack.reason}`)];
};

const failedText = (run: PrewarmRun) => run.message ?? `exit ${run.exitCode}`;

const runText = (run: PrewarmRun, context: LinesContext) => {
  const when = ago(context.now - run.endedAt);
  const took = durationText(run.endedAt - run.startedAt);
  const at = run.sha === null ? "" : ` at ${shortSha(run.sha)}`;
  if (run.outcome === "succeeded") return `succeeded ${when} in ${took}${at}`;
  return context.style.warn(`failed ${when} after ${took}${at} (${failedText(run)})`);
};

export const resultText = (project: PrewarmProjectStatus, context: LinesContext) => {
  const checked = project.checked;
  if (checked?.upToDate && checked.sha !== null) {
    return `up to date at ${shortSha(checked.sha)}, checked ${ago(context.now - checked.at)}`;
  }
  if (project.lastRun) return runText(project.lastRun, context);
  return "not prewarmed yet";
};

const projectLines = (context: LinesContext) => (project: PrewarmProjectStatus) => {
  const where = underHomeAsTilde(project.checkout, context.home);
  const failed = project.lastRun?.outcome === "failed";
  const log = failed
    ? [context.style.dim(`log ${underHomeAsTilde(project.log, context.home)}`)]
    : [];
  return [
    `${where} ${context.style.dim(`(${project.ref})`)}: ${resultText(project, context)}`,
    context.style.dim(`$ ${commandText(project.command)}`),
    ...log,
  ];
};

export const prewarmLines = (status: PrewarmStatus, context: LinesContext) => [
  scheduleLine(status, context),
  ...runningLines(status, context),
  ...heldBackLines(status, context),
  ...status.projects.flatMap(projectLines(context)),
];
