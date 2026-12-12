import { CLEAR_LINE } from "./terminal-escapes.ts";
import type { Style } from "./terminal-output.ts";

export const FRAME_MS = 80;
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SHOW_ELAPSED_AFTER_MS = 1000;
const SECONDS_PER_MINUTE = 60;

export const formatElapsed = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  if (seconds < SECONDS_PER_MINUTE) return `${seconds}s`;
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = String(seconds % SECONDS_PER_MINUTE).padStart(2, "0");
  return `${minutes}m ${rest}s`;
};

const FRAME_CHROME = 12;

const fitLabel = (label: string, columns: number) => {
  const room = columns - FRAME_CHROME;
  if (label.length <= room) return label;
  return `${label.slice(0, Math.max(0, room - 1))}…`;
};

export const spinnerFrame = (style: Style, label: string, elapsedMs: number, columns: number) => {
  const glyph = FRAMES[Math.floor(elapsedMs / FRAME_MS) % FRAMES.length]!;
  const elapsed =
    elapsedMs < SHOW_ELAPSED_AFTER_MS ? "" : ` ${style.dim(formatElapsed(elapsedMs))}`;
  return `${CLEAR_LINE}${style.accent(glyph)} ${fitLabel(label, columns)}${elapsed}`;
};
