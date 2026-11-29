import { Forbidden, GitHubUnavailable, NotFound, type UserClaims } from "@warmbuild/api";
import type { TenantRow } from "@warmbuild/backend/Tenants";
import { Effect } from "effect";
import { GitHubApp, type AppRepository, type GitHubError } from "./GitHub.ts";
import type { Role } from "./Store.ts";

// What the dashboard's "Set up CI" view reads from GitHub, as the account's App installation:
// the account's repositories, and one repository's workflow files on its default branch. The plan
// itself is made in the browser (`@warmbuild/api/workflow-setup`), so a workflow pasted by hand
// gets the same plan.

const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export const unavailable = (error: GitHubError) =>
  new GitHubUnavailable({ message: error.message });

const installationOf = (tenant: TenantRow) =>
  tenant.installation_id
    ? Effect.succeed(tenant.installation_id)
    : Effect.fail(new NotFound({ message: `the GitHub App is not installed on ${tenant.login}` }));

const repositoryView = (repository: AppRepository) => ({
  fullName: repository.fullName,
  private: repository.private,
  defaultBranch: repository.defaultBranch,
});

// Every repository the installation sees that the account owns, for an admin of the account.
export const githubRepositories = Effect.fn("githubRepositories")(function* (
  tenant: TenantRow,
  role: Role,
) {
  if (role !== "admin") {
    return yield* new Forbidden({
      message: "only an admin of the account can list its repositories",
    });
  }
  const app = yield* GitHubApp;
  const installationId = yield* installationOf(tenant);
  const repositories = yield* app.repositories(installationId).pipe(Effect.mapError(unavailable));
  return repositories.filter((repository) => repository.ownerId === tenant.id).map(repositoryView);
});

// An admin of the account reads every repository's workflows; a member only those of the
// repositories GitHub lists them as a collaborator on.
const mayRead = (
  installationId: string,
  repository: AppRepository,
  user: UserClaims,
  role: Role,
) => {
  if (role === "admin") return Effect.succeed(true);
  return GitHubApp.use((app) =>
    app.isCollaborator(installationId, repository.fullName, user.login),
  );
};

export interface Access {
  readonly user: UserClaims;
  readonly role: Role;
}

// One of the account's repositories that the user may read, with the installation that sees it.
export const readableRepository = Effect.fn("readableRepository")(function* (
  tenant: TenantRow,
  access: Access,
  name: string,
) {
  // One answer for a repository that does not exist and one the user may not read.
  const notFound = new NotFound({
    message: `no repository ${name} of ${tenant.login} you can read`,
  });
  if (!REPOSITORY.test(name)) return yield* notFound;
  const app = yield* GitHubApp;
  const installationId = yield* installationOf(tenant);
  const repository = yield* app.repository(installationId, name).pipe(Effect.mapError(unavailable));
  if (!repository || repository.ownerId !== tenant.id) return yield* notFound;
  const allowed = yield* mayRead(installationId, repository, access.user, access.role).pipe(
    Effect.mapError(unavailable),
  );
  if (!allowed) return yield* notFound;
  return { installationId, repository };
});

export const repositoryWorkflows = Effect.fn("repositoryWorkflows")(function* (
  tenant: TenantRow,
  access: Access,
  name: string,
) {
  const app = yield* GitHubApp;
  const { installationId, repository } = yield* readableRepository(tenant, access, name);
  const files = yield* app
    .workflowFiles(installationId, repository.fullName, repository.defaultBranch)
    .pipe(Effect.mapError(unavailable));
  return {
    repository: repository.fullName,
    defaultBranch: repository.defaultBranch,
    readable: files !== undefined,
    files: files ?? [],
  };
});
