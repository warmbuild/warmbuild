import {
  type Crash,
  type CrashGroup,
  crashSignature,
  earlierOccurrence,
} from "@warmbuild/api/ci-report/crashes";
import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import type { Insights } from "@warmbuild/api/web-api/insights";
import { crashMarkdown } from "./markdown.ts";

const CACHE_HOST = /^cache[.-]/;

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

export const crashLog = (report: CiReport, actions: boolean): Array<string> =>
  (report.crashes ?? []).flatMap((crash) => {
    if (!crash.text) return [];
    const during = crash.test ? ` in ${crash.test}` : "";
    const title = `Warmbuild: ${crash.process} crashed (${crash.exception})${during}`;
    return actions ? [`::group::${title}`, crash.text, "::endgroup::"] : [title, crash.text, ""];
  });
