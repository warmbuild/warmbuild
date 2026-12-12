import {
  Forbidden,
  GitHubUnavailable,
  Invalid,
  NotFound,
  type RepositoryWorkflows,
  type UserClaims,
} from "@warmbuild/api";
import { changes, planWorkflows, type WorkflowPlan } from "@warmbuild/api/workflow-setup";
import type { TenantRow } from "@warmbuild/backend/tenants";
import { Effect } from "effect";
import {
  GitHubApp,
  type AppRepository,
  type GitHubError,
  type PullRequestDraft,
  type WorkflowFile,
} from "./github.ts";
import type { Role } from "./store.ts";

// What the dashboard's "Set up CI" view reads from GitHub, as the account's App installation:
// the account's repositories, and one repository's workflow files on its default branch. The plan
// itself is made in the browser (`@warmbuild/api/workflow-setup`), so a workflow pasted by hand
// gets the same plan. With the App's Contents, Workflows and Pull requests permissions an admin
// has Warmbuild open the pull request instead: the server plans again from the files it reads
// itself, so what it commits is the plan and nothing a browser sent.

// What the App needs to commit to `.github/workflows` and open a pull request: GitHub asks for
// the Workflows permission on top of Contents for any change to a workflow file.
const PULL_REQUEST_PERMISSIONS = ["contents", "workflows", "pull_requests"];
const WRITE = "write";
const SETUP_TITLE = "ci: cache Xcode builds with Warmbuild";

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

const mayOpenPullRequests = (permissions: Readonly<Record<string, string>>) =>
  PULL_REQUEST_PERMISSIONS.every((name) => permissions[name] === WRITE);

const pullRequestBlocked = (
  access: Access,
  permitted: boolean,
): RepositoryWorkflows["pullRequestBlocked"] => {
  if (access.role !== "admin") return "role";
  return permitted ? null : "permission";
};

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
  const permissions = yield* app.permissions(installationId).pipe(Effect.mapError(unavailable));
  const blocked = pullRequestBlocked(access, mayOpenPullRequests(permissions));
  const workflows: RepositoryWorkflows = {
    repository: repository.fullName,
    defaultBranch: repository.defaultBranch,
    readable: files !== undefined,
    files: (files ?? []).map((file) => ({ path: file.path, text: file.text })),
    canOpenPullRequest: files !== undefined && blocked === null,
    pullRequestBlocked: blocked,
  };
  return workflows;
});

// ---- The setup pull request ----

const jobLines = (plan: WorkflowPlan) => [
  `- \`${plan.path}\`: ${plan.jobs.map((job) => `\`${job.job}\` (${job.status})`).join(", ")}`,
];

const pullRequestBody = (plans: ReadonlyArray<WorkflowPlan>, defaultBranch: string) =>
  [
    "Adds the [Warmbuild](https://warmbuild.dev/) Action before each Xcode build, with",
    "`id-token: write` so the Action signs in with the job's OIDC token, and a",
    "`workflow_dispatch` trigger so the dashboard can start the workflow to fill the cache.",
    "",
    ...plans.flatMap(jobLines),
    "",
    "This pull request's own run only reads the cache, which is empty, so it shows no hits. After",
    `the merge, the push to \`${defaultBranch}\` fills the cache, and the pull requests after it`,
    "read what it compiled. The job summary shows each run's time before and after.",
  ].join("\n");

// Each run gets its own branch, so a second try never collides with the first.
const branchName = (now: number) => `warmbuild/set-up-${now.toString(36)}`;

const draftFile = (plan: WorkflowPlan, files: ReadonlyArray<WorkflowFile>) => {
  const sha = files.find((file) => file.path === plan.path)?.sha;
  return sha === undefined ? [] : [{ path: plan.path, text: plan.text, sha }];
};

const setupDraft = (
  plans: ReadonlyArray<WorkflowPlan>,
  files: ReadonlyArray<WorkflowFile>,
  defaultBranch: string,
): PullRequestDraft => ({
  base: defaultBranch,
  branch: branchName(Date.now()),
  title: SETUP_TITLE,
  body: pullRequestBody(plans, defaultBranch),
  files: plans.flatMap((plan) => draftFile(plan, files)),
});

const NO_PERMISSION =
  "the GitHub App may not open pull requests: it needs the Contents, Workflows and Pull " +
  "requests permissions (read and write)";

export const openSetupPullRequest = Effect.fn("openSetupPullRequest")(function* (
  tenant: TenantRow,
  access: Access,
  name: string,
  actionRef: string,
) {
  if (access.role !== "admin") {
    return yield* new Forbidden({ message: "only an admin of the account can open it" });
  }
  const app = yield* GitHubApp;
  const { installationId, repository } = yield* readableRepository(tenant, access, name);
  const permissions = yield* app.permissions(installationId).pipe(Effect.mapError(unavailable));
  if (!mayOpenPullRequests(permissions)) return yield* new Forbidden({ message: NO_PERMISSION });
  const files = yield* app
    .workflowFiles(installationId, repository.fullName, repository.defaultBranch)
    .pipe(Effect.mapError(unavailable));
  const plans = planWorkflows(files ?? [], { actionRef }).filter(changes);
  if (plans.length === 0) {
    return yield* new Invalid({ message: `no workflow of ${repository.fullName} needs a change` });
  }
  const draft = setupDraft(plans, files ?? [], repository.defaultBranch);
  const opened = yield* app
    .openPullRequest(installationId, repository.fullName, draft)
    .pipe(Effect.mapError(unavailable));
  return { ...opened, branch: draft.branch };
});
