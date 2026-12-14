import type { StoredCiReport } from "@warmbuild/api";
import { missingTargets, targetHistory } from "@warmbuild/dev/analytics/analytics";
import { iso, sec, shortSha } from "./views.ts";

// Kept short for an agent's context.
const MAX_CANDIDATES = 5;
const LISTED_JOBS = 10;

type TargetHistory = ReturnType<typeof targetHistory>;

const KEYS_NOTE =
  "Cache keys are hashes, so this compares each job's recorded Xcode, runner, ref, event and " +
  "commit, not the keys' inputs.";

const missVerdict = (
  name: string,
  history: TargetHistory,
  changed: ReadonlyArray<{ readonly field: string }>,
) => {
  const latest = history.jobs[0];
  const fields = new Set(changed.map((change) => change.field));
  if (!latest) {
    return `No recent job reports the target ${name}; target names are as in latest_ci_report.`;
  }
  if (latest.misses === 0) return `The newest job had no misses in ${name}.`;
  if (history.lastFullHit === null) {
    return (
      `No recent job built ${name} without misses: CI may not fill the cache for it (only ` +
      "pushes to the default branch write), or one of its inputs changes on every build (a " +
      "generated file, a build number, a timestamp)."
    );
  }
  if (fields.has("xcode")) {
    return (
      "Xcode changed since the last job without misses; keys differ between Xcode versions, so " +
      "the cache refills on the next default-branch build."
    );
  }
  if (fields.has("runner")) {
    return (
      "The runner image changed since the last job without misses; a different SDK or " +
      "toolchain gives different keys."
    );
  }
  if (changed.length === 0) {
    return (
      `Job ${history.lastFullHit} had the same Xcode, runner, ref, event and commit without ` +
      "misses: the cache entries were likely gone (expired after 14 days) or the build ran " +
      "different settings."
    );
  }
  return (
    `Since job ${history.lastFullHit} (no misses) the ${[...fields].join(", ")} changed: ` +
    "sources or settings that differ from what CI built miss until the default branch builds " +
    "them."
  );
};

const missCandidates = (newest: StoredCiReport | undefined, target: string | undefined) => {
  if (target !== undefined || !newest) return [];
  return missingTargets(newest, MAX_CANDIDATES).map((candidate) => ({
    name: candidate.name,
    hits: candidate.cacheHits,
    misses: candidate.cacheMisses,
    compileSec: sec(candidate.compileMs),
  }));
};

const changedFields = (history: TargetHistory) =>
  history.changed.map((change) => ({
    field: change.field,
    from: change.field === "sha" ? shortSha(change.from) : change.from,
    to: change.field === "sha" ? shortSha(change.to) : change.to,
  }));

const jobsView = (history: TargetHistory) =>
  history.jobs.slice(0, LISTED_JOBS).map((job) => ({
    jobId: job.id,
    at: iso(job.createdAt),
    ref: job.ref,
    sha: shortSha(job.sha),
    xcode: job.xcode,
    hits: job.hits,
    misses: job.misses,
  }));

export const cacheMissView = (
  rows: ReadonlyArray<StoredCiReport>,
  target: string | undefined,
  jobs: number,
) => {
  const recent = rows.slice(0, jobs);
  const newest = recent[0];
  const candidates = missCandidates(newest, target);
  const name = target ?? candidates[0]?.name;
  if (name === undefined) {
    return {
      target: null,
      candidates,
      jobs: [],
      lastJobWithoutMisses: null,
      changed: [],
      verdict: newest ? "The newest job had no cache misses." : "No CI reports yet.",
    };
  }
  const history = targetHistory(name, recent);
  const changed = changedFields(history);
  const verdict = missVerdict(name, history, changed);
  return {
    target: name,
    candidates,
    jobs: jobsView(history),
    lastJobWithoutMisses: history.lastFullHit,
    changed,
    verdict: `${verdict} ${KEYS_NOTE}`,
  };
};
