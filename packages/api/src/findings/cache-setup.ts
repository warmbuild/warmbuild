import type { CiReport } from "../ci-report/ci-report.ts";
import type { Finding } from "./findings.ts";
import { groupReasons, jobCacheability } from "../ci-report/cacheability.ts";
import { compileParallelism, median, plural, seconds, sum } from "../report-figures.ts";

const MAX_SCRIPT_JOBS = 10;
// A Run Script target is named once it missed in at least 3 jobs and in 60% of the jobs read.
const MIN_SCRIPT_MISS_JOBS = 3;
const MIN_SCRIPT_MISS_SHARE = 0.6;
const MIN_UNCACHEABLE_SHARE = 0.02;
const MIN_UNCACHEABLE_TASKS = 10;
const MAX_REASON_ITEMS = 6;
const MAX_SCRIPT_ITEMS = 4;
const MAX_NAMED_TARGETS = 4;

type JobCacheability = NonNullable<ReturnType<typeof jobCacheability>>;
type ReasonGroup = ReturnType<typeof groupReasons>[number];

const hasCacheability = (report: CiReport) => report.builds.some((build) => build.cacheability);

const scriptTargetCounts = (jobs: ReadonlyArray<CiReport>) => {
  const counts = new Map<string, number>();
  const targets = jobs.flatMap((job) => jobCacheability(job.builds)!.scriptTargets);
  for (const name of targets) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};

const repeatedScriptTargets = (counts: ReadonlyMap<string, number>, jobs: number) =>
  [...counts]
    .filter(
      ([, misses]) => misses >= MIN_SCRIPT_MISS_JOBS && misses >= jobs * MIN_SCRIPT_MISS_SHARE,
    )
    .map(([name]) => name);

const cacheHitRate = (report: CiReport) => {
  const hits = report.builds.reduce((total, build) => total + build.cacheHits, 0);
  const lookups = hits + report.builds.reduce((total, build) => total + build.cacheMisses, 0);
  return lookups > 0 ? hits / lookups : 0;
};

const uncachedCompileMs = (report: CiReport) => {
  const perTarget = report.builds.flatMap((build) =>
    (build.cacheability?.targets ?? []).map((counts) => {
      const time = build.targets.find((each) => each.name === counts.target);
      if (!time) return 0;
      const uncachedShare = counts.uncacheable / Math.max(1, counts.cacheable + counts.uncacheable);
      return time.compileMs * uncachedShare;
    }),
  );
  return sum(perTarget);
};

const uncacheableSaveMs = (newest: CiReport, job: JobCacheability) => {
  const ms = uncachedCompileMs(newest);
  if (job.uncacheable <= 0 || ms <= 0) return null;
  return Math.round(ms * compileParallelism(newest) * cacheHitRate(newest));
};

const reasonItem = (group: ReasonGroup) => {
  const named = group.targets.filter(Boolean).slice(0, MAX_NAMED_TARGETS).join(", ") || "the build";
  const hidden = group.targets.length - MAX_NAMED_TARGETS;
  const more = hidden > 0 ? ` and ${hidden} more` : "";
  return {
    name: group.what,
    value: `${plural(group.tasks, "task")} in ${named}${more}: ${group.fix}`,
  };
};

const scriptItem = (name: string, misses: number | undefined, jobs: number) => ({
  name: `${name}: likely a script-generated input`,
  value: `misses in ${misses} of the last ${jobs} jobs after its Run Script phase, while the rest of the build hits. If the script writes a source file (a build number, a date, generated code) on every build, write it only when its content changes.`,
});

const uncacheableTitle = (job: JobCacheability, share: number, scriptTargets: number) =>
  job.uncacheable > 0
    ? `${Math.round(share * 100)}% of compile tasks can't use the cache`
    : `${plural(scriptTargets, "target")} miss after a Run Script phase`;

const uncacheableDetail = (job: JobCacheability, reasons: number) => {
  if (job.uncacheable <= 0)
    return "These targets recompile on almost every build although the rest of it comes from the cache, and a Run Script phase of theirs runs first.";
  const total = (job.cacheable + job.uncacheable).toLocaleString("en");
  const named = reasons ? `, for ${plural(reasons, "reason")} Xcode named` : "";
  return `In the newest job, ${job.uncacheable.toLocaleString("en")} of ${total} compile tasks ran without the compilation cache${named}.`;
};

export const uncacheable = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const newest = reports.find(hasCacheability);
  if (!newest) return [];
  const job = jobCacheability(newest.builds)!;
  const total = job.cacheable + job.uncacheable;
  const scriptJobs = reports.filter(hasCacheability).slice(0, MAX_SCRIPT_JOBS);
  const scriptCounts = scriptTargetCounts(scriptJobs);
  const scriptTargets = repeatedScriptTargets(scriptCounts, scriptJobs.length);
  const share = total > 0 ? job.uncacheable / total : 0;
  const fewUncacheable = share < MIN_UNCACHEABLE_SHARE || job.uncacheable < MIN_UNCACHEABLE_TASKS;
  if (fewUncacheable && scriptTargets.length === 0) return [];
  const groups = groupReasons(job.reasons);
  const scriptItems = scriptTargets
    .slice(0, MAX_SCRIPT_ITEMS)
    .map((name) => scriptItem(name, scriptCounts.get(name), scriptJobs.length));
  return [
    {
      kind: "uncacheable",
      title: uncacheableTitle(job, share, scriptTargets.length),
      detail: uncacheableDetail(job, groups.length),
      fix: groups[0]?.fix ?? "See each target.",
      saveMs: uncacheableSaveMs(newest, job),
      items: [...groups.slice(0, MAX_REASON_ITEMS).map(reasonItem), ...scriptItems],
    },
  ];
};

export const packageFetch = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const withRemote = reports.filter(
    (r) =>
      (r.packages?.remotePins ?? 0) > 0 && (r.packages?.fetchMs ?? r.packages?.resolveMs) != null,
  );
  if (withRemote.length < 2) return [];
  const fetch = median(withRemote.map((r) => r.packages!.fetchMs ?? r.packages!.resolveMs ?? 0));
  if (fetch < 20_000) return [];
  const resolve = median(withRemote.map((r) => r.packages!.resolveMs ?? 0));
  const pins = withRemote[0]!.packages!.remotePins!;
  return [
    {
      kind: "package-fetch",
      title: `Swift packages take ${seconds(fetch)} to fetch in every job`,
      detail: `Xcode clones ${plural(pins, "remote package")} before each build (median of ${plural(withRemote.length, "job")}: ${seconds(fetch)} fetching and checking out, ${seconds(resolve)} resolving in all).`,
      fix: "Warmbuild's Action 1.13 or later brings SourcePackages back on a fresh runner when the job signs in with GitHub OIDC (input packages, on by default) and the checkout commits Package.resolved. With a token, or another CI, cache the clones with actions/cache: path SourcePackages, key from hashFiles('**/Package.resolved') and the Xcode version, restored before xcodebuild, and pass -clonedSourcePackagesDirPath SourcePackages to every xcodebuild call so resolution finds them.",
      saveMs: null,
      items: [],
    },
  ];
};

export const statCache = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const ms = median(
    reports.map((r) =>
      sum(
        r.builds.flatMap((b) =>
          b.rules.filter((x) => x.rule === "ClangStatCache").map((x) => x.taskMs),
        ),
      ),
    ),
  );
  if (ms < 10_000) return [];
  return [
    {
      kind: "stat-cache",
      title: `Every build first spends ${seconds(ms)} indexing the SDK`,
      detail:
        "Build stat cache (ClangStatCache) runs when DerivedData has no SDKStatCaches.noindex, as on every fresh runner.",
      fix: "Restore DerivedData/SDKStatCaches.noindex with actions/cache, keyed on the Xcode version.",
      saveMs: Math.round(ms),
      items: [],
    },
  ];
};
