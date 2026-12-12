// Number formats shared by the dashboard pages. Values and units are joined with a no-break space
// so a table cell never wraps between them.
const NBSP = " ";

export const bytes = (n: number) => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)}${NBSP}${units[i]}`;
};

/** Short durations: 4.5 s, 61 s, 3.2 min, 1.4 h. */
export const duration = (ms: number) => {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}${NBSP}s`;
  if (s < 90) return `${Math.round(s)}${NBSP}s`;
  if (s < 5400) return `${(s / 60).toFixed(s < 600 ? 1 : 0)}${NBSP}min`;
  return `${(s / 3600).toFixed(1)}${NBSP}h`;
};

/** Integer cents as dollars: $100, $12.50. */
export const usd = (cents: number) =>
  `${cents < 0 ? "−" : ""}$${(Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;

export const count = (n: number) => Math.round(n).toLocaleString("en-US");
export const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "–";
export const date = (ms: number | null) =>
  ms === null
    ? "never"
    : new Date(ms).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
export const dateTime = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${count(n)} ${n === 1 ? one : many}`;

/** "just now", "12 min ago", "3 h ago", "2 days ago", then the date. */
export const ago = (ms: number, now = Date.now()) => {
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}${NBSP}min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}${NBSP}h ago`;
  if (s < 14 * 86_400)
    return `${Math.round(s / 86_400)}${NBSP}${Math.round(s / 86_400) === 1 ? "day" : "days"} ago`;
  return date(ms);
};
