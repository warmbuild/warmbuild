// Early morning: the Mac is usually idle, and the cache is warm before the first build of the day.
export const DEFAULT_PREWARM_WINDOW = "05:00-09:00";

const MINUTES_PER_DAY = 24 * 60;
const MS_PER_MINUTE = 60_000;
const WINDOW_TEXT = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/;

export interface PrewarmWindow {
  readonly fromMinutes: number;
  readonly untilMinutes: number;
}

const minutesOf = (hours: string, minutes: string) => {
  const hour = Number(hours);
  const minute = Number(minutes);
  if (hour > 23 || minute > 59) return undefined;
  return hour * 60 + minute;
};

export const parseWindow = (text: string): PrewarmWindow | undefined => {
  const match = WINDOW_TEXT.exec(text);
  if (!match) return undefined;
  const fromMinutes = minutesOf(match[1]!, match[2]!);
  const untilMinutes = minutesOf(match[3]!, match[4]!);
  if (fromMinutes === undefined || untilMinutes === undefined) return undefined;
  if (fromMinutes === untilMinutes) return undefined;
  return { fromMinutes, untilMinutes };
};

export const defaultWindow = parseWindow(DEFAULT_PREWARM_WINDOW)!;

export const windowOrDefault = (text: string | undefined) =>
  (text === undefined ? undefined : parseWindow(text)) ?? defaultWindow;

const clock = (minutes: number) => {
  const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
  return `${hours}:${String(minutes % 60).padStart(2, "0")}`;
};

export const windowText = (window: PrewarmWindow) =>
  `${clock(window.fromMinutes)}-${clock(window.untilMinutes)}`;

// A window that ends before it starts runs past midnight (23:00-03:00).
const lengthMs = (window: PrewarmWindow) => {
  const minutes = (window.untilMinutes - window.fromMinutes + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return minutes * MS_PER_MINUTE;
};

// Local time, so the window follows the Mac's time zone and daylight saving.
const startOnDay = (window: PrewarmWindow, now: number, dayOffset: number) => {
  const day = new Date(now);
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate() + dayOffset);
  start.setMinutes(window.fromMinutes);
  return start.getTime();
};

export const windowStartAt = (window: PrewarmWindow, now: number): number | undefined => {
  const starts = [startOnDay(window, now, 0), startOnDay(window, now, -1)];
  return starts.find((start) => start <= now && now < start + lengthMs(window));
};

export const nextWindowStart = (window: PrewarmWindow, now: number) => {
  const today = startOnDay(window, now, 0);
  return today > now ? today : startOnDay(window, now, 1);
};
