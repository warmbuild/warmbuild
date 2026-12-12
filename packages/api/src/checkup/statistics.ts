export const seconds = (from?: string | null, to?: string | null) => {
  if (!from || !to) return 0;
  return Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);
};

export const sum = (values: ReadonlyArray<number>) =>
  values.reduce((total, value) => total + value, 0);

export const percentile = (values: ReadonlyArray<number>, fraction: number) => {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((left, right) => left - right);
  const rank = Math.ceil(fraction * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? 0;
};

export const round = (value: number, digits = 0) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

export const share = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);
