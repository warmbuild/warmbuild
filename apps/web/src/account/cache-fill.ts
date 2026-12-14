import { type CacheFill, Forbidden, type FillWorkflow, GitHubUnavailable } from "@warmbuild/api";
import { runsWarmbuild } from "@warmbuild/api/workflow/setup";
import { CiReports } from "@warmbuild/backend/ci-reports";
import type { TenantRow } from "@warmbuild/backend/tenants";
import { Effect } from "effect";
import { type Access, readableRepository, unavailable } from "./ci-setup.ts";
import { storeDown } from "../api-access.ts";
import {
  type ActionsWorkflow,
  type AppRepository,
  type DispatchOutcome,
  GitHubApp,
} from "../github/github.ts";

// The cache API lets workflow_dispatch write on the default branch, so a dispatched run fills
// the cache without waiting for a push.

const REPORTS_FOR_NAMES = 60;
const DISPATCH_PERMISSION = "write";

const reportedWorkflows = (tenantId: string, repository: string) =>
  Effect.gen(function* () {
    const reports = yield* CiReports;
    const rows = yield* reports
      .recent(tenantId, repository, REPORTS_FOR_NAMES)
      .pipe(Effect.catch(storeDown));
    return new Set(rows.map((row) => row.report.job.workflow));
  });

const filesRunningWarmbuild = (installationId: string, repository: AppRepository) =>
  Effect.gen(function* () {
    const app = yield* GitHubApp;
    const files = yield* app.workflowFiles(
      installationId,
      repository.fullName,
      repository.defaultBranch,
    );
    const running = (files ?? []).filter((file) => runsWarmbuild(file.text));
    return running.map((file) => file.path);
  });

const isWarmbuildWorkflow =
  (names: ReadonlySet<string>, paths: ReadonlyArray<string>) => (workflow: ActionsWorkflow) =>
    names.has(workflow.name) || names.has(workflow.path) || paths.includes(workflow.path);

const byPath = (path: string): FillWorkflow => ({ name: path, path });

const warmbuildWorkflows = (tenantId: string, installationId: string, repository: AppRepository) =>
  Effect.gen(function* () {
    const app = yield* GitHubApp;
    const names = yield* reportedWorkflows(tenantId, repository.fullName);
    const paths = yield* filesRunningWarmbuild(installationId, repository);
    const listed = yield* app.actionsWorkflows(installationId, repository.fullName);
    if (!listed) return paths.map(byPath);
    return listed.filter(isWarmbuildWorkflow(names, paths));
  });

const mayDispatch = (permissions: Readonly<Record<string, string>>) =>
  permissions.actions === DISPATCH_PERMISSION;

const blockedBy = (access: Access, permitted: boolean): CacheFill["blocked"] => {
  if (access.role !== "admin") return "role";
  return permitted ? null : "permission";
};

export const cacheFill = Effect.fn("cacheFill")(function* (
  tenant: TenantRow,
  access: Access,
  name: string,
) {
  const app = yield* GitHubApp;
  const { installationId, repository } = yield* readableRepository(tenant, access, name);
  const permissions = yield* app.permissions(installationId).pipe(Effect.mapError(unavailable));
  const workflows = yield* warmbuildWorkflows(tenant.id, installationId, repository).pipe(
    Effect.mapError(unavailable),
  );
  const blocked = blockedBy(access, mayDispatch(permissions));
  const fill: CacheFill = {
    repository: repository.fullName,
    defaultBranch: repository.defaultBranch,
    canDispatch: blocked === null,
    blocked,
    workflows,
  };
  return fill;
});

const NO_PERMISSION =
  "the GitHub App may not start workflows: it needs the Actions permission (read and write)";

export const fillCache = Effect.fn("fillCache")(function* (
  tenant: TenantRow,
  access: Access,
  name: string,
) {
  if (access.role !== "admin") {
    return yield* new Forbidden({ message: "only an admin of the account can start workflows" });
  }
  const fill = yield* cacheFill(tenant, access, name);
  if (!fill.canDispatch) return yield* new Forbidden({ message: NO_PERMISSION });
  const app = yield* GitHubApp;
  const { installationId } = yield* readableRepository(tenant, access, name);
  const outcomes = yield* Effect.forEach(fill.workflows, (workflow) =>
    app
      .dispatchWorkflow(installationId, fill.repository, workflow.path, fill.defaultBranch)
      .pipe(Effect.map((outcome) => ({ workflow, outcome }))),
  ).pipe(Effect.mapError(unavailable));
  const refused = outcomes.find((entry) => entry.outcome === "refused");
  if (refused) {
    const message = `GitHub refused to start ${refused.workflow.path}`;
    return yield* new GitHubUnavailable({ message });
  }
  const withOutcome = (outcome: DispatchOutcome) =>
    outcomes.filter((entry) => entry.outcome === outcome).map((entry) => entry.workflow);
  return { started: withOutcome("started"), withoutTrigger: withOutcome("no-trigger") };
});
