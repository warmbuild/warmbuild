const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export const githubUrl = (repository: string, action: "edit" | "new", branch: string, path = "") =>
  `https://github.com/${encodePath(repository)}/${action}/${encodePath(branch)}/${encodePath(path)}`;

export const repositoryHash = (tenantId: string, repository: string) =>
  `#/t/${tenantId}/setup/${encodePath(repository)}`;
