import {
  type Crash,
  type CrashGroup,
  crashSignature,
  earlierOccurrence,
} from "@warmbuild/api/Crashes";
import type { CiReport } from "@warmbuild/api/CiReport";
import type { Insights } from "@warmbuild/api/web-api-insights";
import { crashMarkdown } from "./markdown.ts";

// After the upload: the job's crashes in the job summary, with the earlier run that had the same
// crash and a link to the full report on the dashboard; the full text in the step's log.

const CACHE_HOST = /^cache[.-]/;

// The dashboard of the stage the cache URL belongs to: cache-dev.<zone> → dev.<zone>,
// cache.<zone> → <zone>.
export const dashboardOf = (cacheUrl: string): string | undefined => {
  if (!URL.canParse(cacheUrl)) return undefined;
  const url = new URL(cacheUrl);
  if (!CACHE_HOST.test(url.hostname)) return undefined;
  url.hostname = url.hostname.replace(CACHE_HOST, "");
  return url.origin;
};

export interface Uploaded {
  readonly insights: Insights;
  readonly tenantId: string;
  readonly cacheUrl: string;
}

// This job's row: the newest with its run, attempt and job name.
const ownJob = (report: CiReport, uploaded: Uploaded | undefined) => {
  const job = report.job;
  return uploaded?.insights.jobs.find(
    (row) => row.runId === job.runId && row.runAttempt === job.runAttempt && row.job === job.job,
  );
};

const crashPage = (web: string, tenantId: string, repository: string, jobId: number) => {
  const repositoryPath = repository.split("/").map(encodeURIComponent).join("/");
  const tenant = encodeURIComponent(tenantId);
  return `${web}/app/#/t/${tenant}/ci/${repositoryPath}/crash/${jobId}`;
};

export const crashSummary = (
  report: CiReport,
  repository: string,
  uploaded: Uploaded | undefined,
): string => {
  const crashes = report.crashes ?? [];
  if (!crashes.length) return "";
  const own = ownJob(report, uploaded);
  const groups = new Map<string, CrashGroup>(
    (uploaded?.insights.crashes ?? []).map((group) => [group.signature, group]),
  );
  const web = uploaded ? dashboardOf(uploaded.cacheUrl) : undefined;
  return crashMarkdown(crashes, {
    repository,
    earlier: (crash: Crash) => {
      const group = groups.get(crashSignature(crash.exception, crash.frames));
      return group && own ? earlierOccurrence(group, own.id) : undefined;
    },
    link: (index) => {
      if (!web || !own || !uploaded || !crashes[index]?.text) return undefined;
      return `${crashPage(web, uploaded.tenantId, repository, own.id)}/${index}`;
    },
  });
};

// Each crash's full text in a collapsed group of the step's log.
export const crashLog = (report: CiReport, actions: boolean): Array<string> =>
  (report.crashes ?? []).flatMap((crash) => {
    if (!crash.text) return [];
    const during = crash.test ? ` in ${crash.test}` : "";
    const title = `Warmbuild: ${crash.process} crashed (${crash.exception})${during}`;
    return actions ? [`::group::${title}`, crash.text, "::endgroup::"] : [title, crash.text, ""];
  });
