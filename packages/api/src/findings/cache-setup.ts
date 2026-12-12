import type { CiReport } from "../ci-report/ci-report.ts";
import type { Finding } from "./findings.ts";
import { groupReasons, jobCacheability } from "../ci-report/cacheability.ts";
import { compileParallelism, median, plural, seconds, sum } from "../report-figures.ts";

export const uncacheable = (reports: ReadonlyArray<CiReport>): Array<Finding> => {
  const r = reports.find((x) => x.builds.some((b) => b.cacheability));
  if (!r) return [];
  const job = jobCacheability(r.builds)!;
  const total = job.cacheable + job.uncacheable;
  const scripts = reports.filter((x) => x.builds.some((b) => b.cacheability)).slice(0, 10);
  const scriptCounts = new Map<string, number>();
  for (const x of scripts)
    for (const t of jobCacheability(x.builds)!.scriptTargets)
      scriptCounts.set(t, (scriptCounts.get(t) ?? 0) + 1);
  const scriptTargets = [...scriptCounts]
    .filter(([, n]) => n >= 3 && n >= scripts.length * 0.6)
    .map(([t]) => t);
  const share = total > 0 ? job.uncacheable / total : 0;
  if ((share < 0.02 || job.uncacheable < 10) && scriptTargets.length === 0) return [];
  const factor = compileParallelism(r);
  const hits = r.builds.reduce((a, b) => a + b.cacheHits, 0);
  const lookups = hits + r.builds.reduce((a, b) => a + b.cacheMisses, 0);
  const hitRate = lookups > 0 ? hits / lookups : 0;
  let ms = 0;
  for (const b of r.builds)
    for (const t of b.cacheability?.targets ?? []) {
      const time = b.targets.find((x) => x.name === t.target);
      if (time) ms += time.compileMs * (t.uncacheable / Math.max(1, t.cacheable + t.uncacheable));
    }
  const groups = groupReasons(job.reasons);
  const top = groups[0];
  const pct = Math.round(share * 100);
  const items = [
    ...groups.slice(0, 6).map((g) => ({
      name: g.what,
      value: `${plural(g.tasks, "task")} in ${g.targets.filter(Boolean).slice(0, 4).join(", ") || "the build"}${g.targets.length > 4 ? ` and ${g.targets.length - 4} more` : ""}: ${g.fix}`,
    })),
    ...scriptTargets.slice(0, 4).map((t) => ({
      name: `${t}: likely a script-generated input`,
      value: `misses in ${scriptCounts.get(t)} of the last ${scripts.length} jobs after its Run Script phase, while the rest of the build hits. If the script writes a source file (a build number, a date, generated code) on every build, write it only when its content changes.`,
    })),
  ];
  return [
    {
      kind: "uncacheable",
      title:
        job.uncacheable > 0
          ? `${pct}% of compile tasks can't use the cache`
          : `${plural(scriptTargets.length, "target")} miss after a Run Script phase`,
      detail:
        job.uncacheable > 0
          ? `In the newest job, ${job.uncacheable.toLocaleString("en")} of ${total.toLocaleString("en")} compile tasks ran without the compilation cache${groups.length ? `, for ${plural(groups.length, "reason")} Xcode named` : ""}.`
          : "These targets recompile on almost every build although the rest of it comes from the cache, and a Run Script phase of theirs runs first.",
      fix: top ? top.fix : "See each target.",
      saveMs: job.uncacheable > 0 && ms > 0 ? Math.round(ms * factor * hitRate) : null,
      items,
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
