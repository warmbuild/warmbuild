import { CurrentUser, Findings, NotFound } from "@warmbuild/api";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { Effect } from "effect";
import type { AccountDeps } from "./deps.ts";
import { actionRef, storeDown, tenantFor } from "../api-access.ts";
import { cacheFill, fillCache } from "./cache-fill.ts";
import { githubRepositories, openSetupPullRequest, repositoryWorkflows } from "./ci-setup.ts";
import { GitHubApp } from "../github/github.ts";

const STATS_DAYS = 30;
const INSIGHT_JOBS = 60;

interface TenantParams {
  readonly params: { readonly tenantId: string };
}
interface RepositoryQuery extends TenantParams {
  readonly query: { readonly repository: string };
}
interface RepositoryPayload extends TenantParams {
  readonly payload: { readonly repository: string };
}
interface CrashParams {
  readonly params: { readonly tenantId: string; readonly reportId: number; readonly index: number };
}

export const repositoryHandlers = ({ env, store, stats, reports, app }: AccountDeps) => {
  const signedInAccess = (tenantId: string) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { tenant, role } = yield* tenantFor(store, user, tenantId);
      return { tenant, viewer: { user, role } };
    });

  const tenantStats = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return yield* stats.forTenant(params.tenantId, STATS_DAYS);
    });

  const repositories = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return yield* reports.repositories(params.tenantId).pipe(Effect.catch(storeDown));
    });

  const insights = ({ params, query }: RepositoryQuery) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      const rows = yield* reports
        .recent(params.tenantId, query.repository, INSIGHT_JOBS)
        .pipe(Effect.catch(storeDown));
      return Findings.insightsOf(query.repository, rows);
    });

  const githubRepositoriesOf = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      const { tenant, role } = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return yield* githubRepositories(tenant, role).pipe(Effect.provideService(GitHubApp, app));
    });

  const workflows = ({ params, query }: RepositoryQuery) =>
    Effect.gen(function* () {
      const { tenant, viewer } = yield* signedInAccess(params.tenantId);
      return yield* repositoryWorkflows(tenant, viewer, query.repository).pipe(
        Effect.provideService(GitHubApp, app),
      );
    });

  const openPullRequest = ({ params, payload }: RepositoryPayload) =>
    Effect.gen(function* () {
      const { tenant, viewer } = yield* signedInAccess(params.tenantId);
      return yield* openSetupPullRequest(tenant, viewer, payload.repository, actionRef(env)).pipe(
        Effect.provideService(GitHubApp, app),
      );
    });

  const fillState = ({ params, query }: RepositoryQuery) =>
    Effect.gen(function* () {
      const { tenant, viewer } = yield* signedInAccess(params.tenantId);
      return yield* cacheFill(tenant, viewer, query.repository).pipe(
        Effect.provideService(GitHubApp, app),
        Effect.provideService(CiReports, reports),
      );
    });

  const startFill = ({ params, payload }: RepositoryPayload) =>
    Effect.gen(function* () {
      const { tenant, viewer } = yield* signedInAccess(params.tenantId);
      return yield* fillCache(tenant, viewer, payload.repository).pipe(
        Effect.provideService(GitHubApp, app),
        Effect.provideService(CiReports, reports),
      );
    });

  const crash = ({ params }: CrashParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      const row = yield* reports
        .get(params.tenantId, params.reportId)
        .pipe(Effect.catch(storeDown));
      const found = row?.report.crashes?.[params.index];
      if (!row || !found)
        return yield* new NotFound({
          message: `no crash ${params.index} in report ${params.reportId}`,
        });
      return {
        repository: row.repository,
        reportId: row.id,
        index: params.index,
        job: row.report.job,
        crash: found,
      };
    });

  return {
    tenantStats,
    repositories,
    insights,
    githubRepositoriesOf,
    workflows,
    openPullRequest,
    fillState,
    startFill,
    crash,
  };
};
