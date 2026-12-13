import { percent } from "../format.ts";

export const jobLabel = (j: { pr: number | null; ref: string }) =>
  j.pr !== null ? `PR #${j.pr}` : j.ref.replace(/^refs\/heads\//, "");

export const prOf = (ref: string) => {
  const match = /^refs\/pull\/(\d+)\//.exec(ref);
  return match ? Number(match[1]) : null;
};

export const hitRate = (hits: number, misses: number) => percent(hits, hits + misses);

export const median = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
