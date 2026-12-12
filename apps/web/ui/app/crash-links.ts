export const repoPath = (repository: string) =>
  repository.split("/").map(encodeURIComponent).join("/");

export const crashHref = (tenantId: string, repository: string, reportId: number, index: number) =>
  `#/t/${encodeURIComponent(tenantId)}/ci/${repoPath(repository)}/crash/${reportId}/${index}`;

export const runHref = (repository: string, runId: string, attempt: number) =>
  `https://github.com/${repository}/actions/runs/${runId}${attempt > 1 ? `/attempts/${attempt}` : ""}`;
