import { timeSavedMs } from "@warmbuild/api/time-saved";
import { plainStyle, type Style } from "./terminal-output.ts";

export interface BuildSavings {
  readonly hits: number;
  readonly misses: number;
  readonly estimatedSavedMs: number | null;
}

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

const TYPOGRAPHIC_MINUS = "−";

export const estimatedSavedMs = (hits: number, missCostMs: number) =>
  hits > 0 ? timeSavedMs(hits, missCostMs) : null;

export const formatCount = (count: number) => NUMBER_FORMAT.format(count);

const hoursAndMinutes = (minutes: number) => {
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  return rest === 0 ? `${formatCount(hours)} h` : `${formatCount(hours)} h ${rest} min`;
};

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
  const saved = style.strong(style.accent(`${TYPOGRAPHIC_MINUS}${duration}`));
  return `, about ${saved}${style.dim(" (estimate)")}`;
};

export const savedLine = (build: BuildSavings, style: Style = plainStyle) => {
  const tasks = build.hits + build.misses;
  if (tasks === 0) return undefined;
  const noun = tasks === 1 ? "compile task" : "compile tasks";
  const hits = style.strong(formatCount(build.hits));
  const counts = `${hits} of ${formatCount(tasks)} ${noun} from the cache`;
  return counts + estimatePart(build.estimatedSavedMs, style);
};
