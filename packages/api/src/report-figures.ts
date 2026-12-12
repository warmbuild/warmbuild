import type { CiReport } from "./ci-report/ci-report.ts";

export const sum = (xs: ReadonlyArray<number>) => xs.reduce((a, b) => a + b, 0);
export const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

export const seconds = (ms: number) => {
  const s = ms / 1000;
  if (s < 90) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  return `${(s / 60).toFixed(s < 600 ? 1 : 0)} min`;
};
export const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const compileParallelism = (r: CiReport) => {
  const task = sum(r.builds.map((b) => b.categories.compile?.taskMs ?? 0));
  const wall = sum(r.builds.map((b) => b.categories.compile?.shareMs ?? 0));
  return task > 0 ? Math.min(1, wall / task) : 1;
};
