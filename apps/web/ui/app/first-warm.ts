import type { DayStats, JobRow } from "@warmbuild/api";
import { type Speedup, speedupOf } from "@warmbuild/api/speedup";

// Where an account is on the way to its first warm CI run, from its jobs (newest first) and its
// daily build statistics: nothing filled the cache yet, a run filled it, or a run read from it.

export type FillState =
  | { readonly kind: "waiting" }
  | { readonly kind: "filled" }
  // The first job that took something from the cache, against the runs before it.
  | { readonly kind: "warm"; readonly job: JobRow; readonly speedup: Speedup | null };

const isWarm = (job: JobRow) => job.cacheHits > 0;

const wroteCache = (job: JobRow) => (job.uploadedBytes ?? 0) > 0;

/** The CI jobs that took something from the cache, newest first. */
export const warmJobs = (jobs: ReadonlyArray<JobRow>) => jobs.filter(isWarm);

const filled = (jobs: ReadonlyArray<JobRow>, days: ReadonlyArray<DayStats>) =>
  jobs.some(wroteCache) || days.some((day) => day.bytesUp > 0);

export const fillStateOf = (
  jobs: ReadonlyArray<JobRow>,
  days: ReadonlyArray<DayStats>,
): FillState => {
  const first = jobs.findLastIndex(isWarm);
  if (first >= 0) {
    const job = jobs[first]!;
    return { kind: "warm", job, speedup: speedupOf(job, jobs.slice(first + 1)) };
  }
  return filled(jobs, days) ? { kind: "filled" } : { kind: "waiting" };
};

// The checklist stays until the first warm run, and shows that run's figure while it is the only
// one; from the second warm run on, the page's own figures say the rest.
const CHECKLIST_WARM_JOBS = 1;

export const showsChecklist = (jobs: ReadonlyArray<JobRow>) =>
  warmJobs(jobs).length <= CHECKLIST_WARM_JOBS;
