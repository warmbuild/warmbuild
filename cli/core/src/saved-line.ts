import { timeSavedMs } from "@warmbuild/api/time-saved";
import { plainStyle, type Style } from "./terminal-output.ts";

// The line a build ends with, and `status` shows for the last build: how many compile tasks the
// cache answered, and about how much time that saved, e.g.
// "1,840 of 1,871 compile tasks from the cache, about −4 min (estimate)". In a terminal the hits
// and the time saved stand out.

export interface BuildSavings {
  readonly hits: number;
  readonly misses: number;
  // Null without hits: no task came from the cache, so nothing was saved.
  readonly estimatedSavedMs: number | null;
}

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

// U+2212, the typographic minus: the time the build did not take.
const MINUS = "−";

export const estimatedSavedMs = (hits: number, missCostMs: number) =>
  hits > 0 ? timeSavedMs(hits, missCostMs) : null;

export const formatCount = (count: number) => NUMBER_FORMAT.format(count);

const hoursAndMinutes = (minutes: number) => {
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  return rest === 0 ? `${formatCount(hours)} h` : `${formatCount(hours)} h ${rest} min`;
};

// "40 s", "4 min", "2 h 5 min"; undefined under half a second, which is no saving to speak of.
export const formatSavedDuration = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return undefined;
  if (seconds < SECONDS_PER_MINUTE) return `${seconds} s`;
  const minutes = Math.round(seconds / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR) return `${minutes} min`;
  return hoursAndMinutes(minutes);
};

const estimatePart = (savedMs: number | null, style: Style) => {
  if (savedMs === null) return "";
  const duration = formatSavedDuration(savedMs);
  if (duration === undefined) return "";
  const saved = style.strong(style.accent(`${MINUS}${duration}`));
  return `, about ${saved}${style.dim(" (estimate)")}`;
};

// Undefined for a build that asked the cache nothing.
export const savedLine = (build: BuildSavings, style: Style = plainStyle) => {
  const tasks = build.hits + build.misses;
  if (tasks === 0) return undefined;
  const noun = tasks === 1 ? "compile task" : "compile tasks";
  const hits = style.strong(formatCount(build.hits));
  const counts = `${hits} of ${formatCount(tasks)} ${noun} from the cache`;
  return counts + estimatePart(build.estimatedSavedMs, style);
};
