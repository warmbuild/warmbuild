// How much faster a CI job got with the cache: its time against the time the same job took
// before anything came from the cache. "Before" is the median of the earlier runs of the same job
// (same workflow, same job id) that compiled with no cache hits, so the run that filled the cache
// counts. One cold run is a baseline already; the median keeps one slow runner from setting it.

export interface TimedJob {
  readonly workflow: string;
  readonly job: string;
  // From the Warmbuild step to the end of the job.
  readonly wallMs: number;
  // Xcode's compilation cache lookups, from the job's build logs.
  readonly cacheHits: number;
  readonly cacheMisses: number;
}

export type Speedup =
  // The job took something from the cache, and earlier runs of it took nothing.
  | {
      readonly kind: "compared";
      readonly beforeMs: number;
      readonly afterMs: number;
      readonly baselineJobs: number;
    }
  // The job took something from the cache, but no earlier run of it compiled without the cache.
  | { readonly kind: "no-baseline"; readonly afterMs: number }
  // The job compiled with no hits: it is a "before" run itself.
  | { readonly kind: "cold"; readonly wallMs: number };

// Within this factor of the baseline either way, a job is as fast as before: runners vary by more.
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

/** The earlier runs of `job` that compiled without the cache, in the order given. */
export const coldRunsOf = (job: TimedJob, earlier: ReadonlyArray<TimedJob>) =>
  earlier.filter((other) => isSameJob(job, other) && isCold(other));

/**
 * `job` against the earlier runs of the same job without cache hits. Null for a job that ran no
 * Xcode build: the cache has nothing to do with its time.
 */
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

/** A duration as a clock reads it: 3:41, or 1:02:09 from an hour on. */
export const clock = (ms: number) => {
  const total = Math.round(Math.max(0, ms) / SECOND_MS);
  const hours = Math.floor(total / HOUR_SECONDS);
  const minutes = Math.floor((total % HOUR_SECONDS) / MINUTE_SECONDS);
  const seconds = total % MINUTE_SECONDS;
  if (hours > 0) return `${hours}:${twoDigits(minutes)}:${twoDigits(seconds)}`;
  return `${minutes}:${twoDigits(seconds)}`;
};

/** How the job's time compares: "2.2× faster", "about as fast", "15% slower". */
export const changeText = (beforeMs: number, afterMs: number) => {
  if (afterMs <= 0 || beforeMs <= 0) return "about as fast";
  const factor = beforeMs / afterMs;
  if (factor < SAME_SPEED_FACTOR && factor > 1 / SAME_SPEED_FACTOR) return "about as fast";
  if (factor >= SAME_SPEED_FACTOR) return `${factor.toFixed(1)}× faster`;
  return `${Math.round((afterMs / beforeMs - 1) * 100)}% slower`;
};

/** "7:58 → 3:41, 2.2× faster": the figure the job summary and the dashboard show. */
export const comparedText = (speedup: Extract<Speedup, { kind: "compared" }>) =>
  `${clock(speedup.beforeMs)} → ${clock(speedup.afterMs)}, ` +
  changeText(speedup.beforeMs, speedup.afterMs);

/** The time the cache saved this job, signed: "−4:17", or "+0:12" when it was slower. */
export const savedText = (speedup: Extract<Speedup, { kind: "compared" }>) => {
  const saved = speedup.beforeMs - speedup.afterMs;
  const sign = saved >= 0 ? "−" : "+";
  return `${sign}${clock(Math.abs(saved))}`;
};
