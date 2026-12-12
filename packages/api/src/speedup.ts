export interface TimedJob {
  readonly workflow: string;
  readonly job: string;
  readonly wallMs: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
}

export type Speedup =
  | {
      readonly kind: "compared";
      readonly beforeMs: number;
      readonly afterMs: number;
      readonly baselineJobs: number;
    }
  | { readonly kind: "no-baseline"; readonly afterMs: number }
  | { readonly kind: "cold"; readonly wallMs: number };

const SAME_SPEED_FACTOR = 1.05;
const SECOND_MS = 1000;
const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 3600;

const compiled = (job: TimedJob) => job.cacheHits + job.cacheMisses > 0;

const isCold = (job: TimedJob) => compiled(job) && job.cacheHits === 0;

const isSameJob = (one: TimedJob, other: TimedJob) =>
  one.workflow === other.workflow && one.job === other.job;

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export const coldRunsOf = (job: TimedJob, earlier: ReadonlyArray<TimedJob>) =>
  earlier.filter((other) => isSameJob(job, other) && isCold(other));

export const speedupOf = (job: TimedJob, earlier: ReadonlyArray<TimedJob>): Speedup | null => {
  if (!compiled(job)) return null;
  if (isCold(job)) return { kind: "cold", wallMs: job.wallMs };
  const cold = coldRunsOf(job, earlier);
  if (cold.length === 0) return { kind: "no-baseline", afterMs: job.wallMs };
  return {
    kind: "compared",
    beforeMs: median(cold.map((run) => run.wallMs)),
    afterMs: job.wallMs,
    baselineJobs: cold.length,
  };
};

const twoDigits = (value: number) => String(value).padStart(2, "0");

export const clock = (ms: number) => {
  const total = Math.round(Math.max(0, ms) / SECOND_MS);
  const hours = Math.floor(total / HOUR_SECONDS);
  const minutes = Math.floor((total % HOUR_SECONDS) / MINUTE_SECONDS);
  const seconds = total % MINUTE_SECONDS;
  if (hours > 0) return `${hours}:${twoDigits(minutes)}:${twoDigits(seconds)}`;
  return `${minutes}:${twoDigits(seconds)}`;
};

export const changeText = (beforeMs: number, afterMs: number) => {
  if (afterMs <= 0 || beforeMs <= 0) return "about as fast";
  const factor = beforeMs / afterMs;
  if (factor < SAME_SPEED_FACTOR && factor > 1 / SAME_SPEED_FACTOR) return "about as fast";
  if (factor >= SAME_SPEED_FACTOR) return `${factor.toFixed(1)}× faster`;
  return `${Math.round((afterMs / beforeMs - 1) * 100)}% slower`;
};

export const comparedText = (speedup: Extract<Speedup, { kind: "compared" }>) =>
  `${clock(speedup.beforeMs)} → ${clock(speedup.afterMs)}, ` +
  changeText(speedup.beforeMs, speedup.afterMs);

export const savedText = (speedup: Extract<Speedup, { kind: "compared" }>) => {
  const saved = speedup.beforeMs - speedup.afterMs;
  const sign = saved >= 0 ? "−" : "+";
  return `${sign}${clock(Math.abs(saved))}`;
};
