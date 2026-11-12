import { type Crash, type CrashGroup, crashSignature, earlierOccurrence } from "@warmbuild/api/Crashes";
import type { CiReport } from "@warmbuild/api/CiReport";
import type { Insights } from "@warmbuild/api/WebApi";
import { crashMarkdown } from "./Markdown.ts";

// After the upload: the job's crashes in the job summary, with the earlier run that had the same
// crash and a link to the full report on the dashboard; the full text in the step's log.

// The dashboard of the stage the cache URL belongs to: warmbuild-cache-dev.… → warmbuild-dev.….
export const dashboardOf = (cacheUrl: string): string | undefined => {
  try {
    const u = new URL(cacheUrl);
    if (!/^warmbuild-cache[.-]/.test(u.hostname)) return undefined;
    u.hostname = u.hostname.replace(/^warmbuild-cache([.-])/, "warmbuild$1");
    return u.origin;
  } catch {
    return undefined;
  }
};

export interface Uploaded {
  readonly insights: Insights;
  readonly tenantId: string;
  readonly cacheUrl: string;
}

export const crashSummary = (report: CiReport, repository: string, uploaded: Uploaded | undefined): string => {
  const crashes = report.crashes ?? [];
  if (!crashes.length) return "";
  const j = report.job;
  // This job's row: the newest with its run, attempt and job name.
  const own = uploaded?.insights.jobs.find((r) => r.runId === j.runId && r.runAttempt === j.runAttempt && r.job === j.job);
  const groups = new Map<string, CrashGroup>((uploaded?.insights.crashes ?? []).map((g) => [g.signature, g]));
  const web = uploaded ? dashboardOf(uploaded.cacheUrl) : undefined;
  return crashMarkdown(crashes, {
    repository,
    earlier: (c: Crash) => {
      const g = groups.get(crashSignature(c.exception, c.frames));
      return g && own ? earlierOccurrence(g, own.id) : undefined;
    },
    link: (i) =>
      web && own && uploaded && crashes[i]?.text
        ? `${web}/app/#/t/${encodeURIComponent(uploaded.tenantId)}/ci/${repository.split("/").map(encodeURIComponent).join("/")}/crash/${own.id}/${i}`
        : undefined,
  });
};

// Each crash's full text in a collapsed group of the step's log.
export const crashLog = (report: CiReport, actions: boolean): Array<string> =>
  (report.crashes ?? []).flatMap((c) => {
    if (!c.text) return [];
    const title = `Warmbuild: ${c.process} crashed (${c.exception})${c.test ? ` in ${c.test}` : ""}`;
    return actions ? [`::group::${title}`, c.text, "::endgroup::"] : [title, c.text, ""];
  });
