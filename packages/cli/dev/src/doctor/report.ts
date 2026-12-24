import {
  type Mark,
  type Notice,
  noticeLines,
  plainStyle,
  type Style,
} from "@warmbuild/core/terminal/output";
import type { Check } from "./doctor.ts";

const CACHE_OFF_CHECK = "server";

const checkMark = (check: Check): Mark => {
  if (check.skipped) return "skip";
  if (check.ok) return "ok";
  return check.id === CACHE_OFF_CHECK ? "fail" : "warn";
};

const COMMAND_FIX = /^(warmbuild|git|export|cd) /;
const FIX_COMMENT = "   (";

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export const fixParts = (fix: string): Pick<Notice, "more" | "command" | "note"> => {
  const [command = fix, ...comment] = fix.split(FIX_COMMENT);
  const isCommand = COMMAND_FIX.test(command) && !command.includes(";");
  if (!isCommand) return { more: [`fix: ${fix}`] };
  if (comment.length === 0) return { command };
  return { command, note: `(${comment.join(FIX_COMMENT)}` };
};

export const checkNotice = (check: Check): Notice => {
  const notice: Notice = { mark: checkMark(check), text: check.detail };
  if (check.ok || !check.fix) return notice;
  return { ...notice, ...fixParts(check.fix) };
};

export const checkLines = (checks: ReadonlyArray<Check>, style: Style = plainStyle) =>
  checks.flatMap((check) => noticeLines(style, checkNotice(check)));

export const doctorSummary = (checks: ReadonlyArray<Check>, style: Style = plainStyle) => {
  const failing = checks.filter((check) => !check.ok).length;
  return style.strong(failing ? `${plural(failing, "problem")} found.` : "No problems found.");
};

export const formatChecks = (checks: ReadonlyArray<Check>, style: Style = plainStyle) => [
  ...checkLines(checks, style),
  "",
  doctorSummary(checks, style),
];

const STATUS_PRIORITY = [
  "server",
  "account",
  "requests",
  "xcconfig",
  "linked",
  "derived-data",
  "xcode",
  "ci",
  "version",
  "prewarm",
];

export const firstProblem = (checks: ReadonlyArray<Check>) =>
  checks
    .filter((check) => !check.ok && !check.skipped)
    .sort((a, b) => STATUS_PRIORITY.indexOf(a.id) - STATUS_PRIORITY.indexOf(b.id))[0];

const MIN_LOOKUPS = 20;
const LOW_HIT_RATE = 0.5;

export const lowHitRate = (hits: number, misses: number) =>
  hits + misses >= MIN_LOOKUPS && hits / (hits + misses) < LOW_HIT_RATE;
