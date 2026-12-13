import type { DayStats, JobRow } from "@warmbuild/api";
import { type Speedup, speedupOf } from "@warmbuild/api/speedup";

export type FillState =
  | { readonly kind: "waiting" }
  | { readonly kind: "filled" }
  | { readonly kind: "warm"; readonly job: JobRow; readonly speedup: Speedup | null };

const isWarm = (job: JobRow) => job.cacheHits > 0;

const wroteCache = (job: JobRow) => (job.uploadedBytes ?? 0) > 0;

export const warmJobs = (jobs: ReadonlyArray<JobRow>) => jobs.filter(isWarm);

const filled = (jobs: ReadonlyArray<JobRow>, days: ReadonlyArray<DayStats>) =>
  jobs.some(wroteCache) || days.some((day) => day.bytesUp > 0);

export const fillStateOf = (
  jobsNewestFirst: ReadonlyArray<JobRow>,
  days: ReadonlyArray<DayStats>,
): FillState => {
  const firstWarm = jobsNewestFirst.findLastIndex(isWarm);
  if (firstWarm >= 0) {
    const job = jobsNewestFirst[firstWarm]!;
    const runsBefore = jobsNewestFirst.slice(firstWarm + 1);
    return { kind: "warm", job, speedup: speedupOf(job, runsBefore) };
  }
  return filled(jobsNewestFirst, days) ? { kind: "filled" } : { kind: "waiting" };
};

const MAX_WARM_JOBS_SHOWING_CHECKLIST = 1;

export const showsChecklist = (jobs: ReadonlyArray<JobRow>) =>
  warmJobs(jobs).length <= MAX_WARM_JOBS_SHOWING_CHECKLIST;
