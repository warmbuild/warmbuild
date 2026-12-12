const padRight = (text: string, width: number) =>
  text.length >= width ? text : text + " ".repeat(width - text.length);

export const padLeft = (text: string, width: number) =>
  text.length >= width ? text : " ".repeat(width - text.length) + text;

export type Cell = readonly [text: string, width: number, align?: "left" | "right"];

export const cells = (row: ReadonlyArray<Cell>) =>
  row
    .map(([text, width, align]) => (align === "right" ? padLeft : padRight)(text, width))
    .join(" ");

export const duration = (ms: number) => {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
};

export const day = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

export const rate = (hits: number, misses: number) =>
  hits + misses === 0 ? "-" : `${Math.round((100 * hits) / (hits + misses))}%`;

export const shortRef = (ref: string) =>
  ref.replace(/^refs\/heads\//, "").replace(/^refs\/pull\/(\d+)\/merge$/, "PR #$1");

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export const formatSplit = (split: Readonly<Record<string, number>>) =>
  Object.entries(split)
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, ms]) => `${k} ${duration(ms)}`)
    .join(", ");
