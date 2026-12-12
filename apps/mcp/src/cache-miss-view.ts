import type { StoredCiReport } from "@warmbuild/api";
import { missingTargets, targetHistory } from "@warmbuild/dev/analytics/analytics";
import { iso, sec } from "./views.ts";

const missVerdict = (
  name: string,
  history: ReturnType<typeof targetHistory>,
  changed: ReadonlyArray<{ readonly field: string }>,
) => {
  const latest = history.jobs[0];
  const fields = new Set(changed.map((c) => c.field));
  return !latest
    ? `No recent job reports the target ${name}; target names are as in latest_ci_report.`
    : latest.misses === 0
      ? `The newest job had no misses in ${name}.`
      : history.lastFullHit === null
        ? `No recent job built ${name} without misses: CI may not fill the cache for it (only pushes to the default branch write), or one of its inputs changes on every build (a generated file, a build number, a timestamp).`
        : fields.has("xcode")
          ? "Xcode changed since the last job without misses; keys differ between Xcode versions, so the cache refills on the next default-branch build."
          : fields.has("runner")
            ? "The runner image changed since the last job without misses; a different SDK or toolchain gives different keys."
            : changed.length === 0
              ? `Job ${history.lastFullHit} had the same Xcode, runner, ref, event and commit without misses: the cache entries were likely gone (expired after 14 days) or the build ran different settings.`
              : `Since job ${history.lastFullHit} (no misses) the ${[...fields].join(", ")} changed: sources or settings that differ from what CI built miss until the default branch builds them.`;
};

export const cacheMissView = (
  rows: ReadonlyArray<StoredCiReport>,
  target: string | undefined,
  jobs: number,
) => {
  const recent = rows.slice(0, jobs);
  const newest = recent[0];
  let candidates: Array<{ name: string; hits: number; misses: number; compileSec: number }> = [];
  if (target === undefined && newest) {
    candidates = missingTargets(newest, 5).map((t) => ({
      name: t.name,
      hits: t.cacheHits,
      misses: t.cacheMisses,
      compileSec: sec(t.compileMs),
    }));
  }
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
  const changed = history.changed.map((c) => ({
    field: c.field,
    from: c.field === "sha" ? c.from.slice(0, 12) : c.from,
    to: c.field === "sha" ? c.to.slice(0, 12) : c.to,
  }));
  const verdict = missVerdict(name, history, changed);
  return {
    target: name,
    candidates,
    jobs: history.jobs.slice(0, 10).map((j) => ({
      jobId: j.id,
      at: iso(j.createdAt),
      ref: j.ref,
      sha: j.sha.slice(0, 12),
      xcode: j.xcode,
      hits: j.hits,
      misses: j.misses,
    })),
    lastJobWithoutMisses: history.lastFullHit,
    changed,
    verdict: `${verdict} Cache keys are hashes, so this compares each job's recorded Xcode, runner, ref, event and commit, not the keys' inputs.`,
  };
};
