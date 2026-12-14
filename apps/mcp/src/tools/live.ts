import { CiReports, type RepositorySummary } from "@warmbuild/backend/ci-reports";
import type { TestKind } from "@warmbuild/api/test-stats";
import { Effect } from "effect";
import { Access, type AccessibleTenant, ToolError } from "../access.ts";
import { cacheMissView } from "../cache-miss-view.ts";
import { CurrentUser } from "../user.ts";
import {
  ciReportView,
  insightsView,
  pickReport,
  type ReportFilter,
  selectionView,
  testsView,
} from "../views.ts";
import { runCiCheckup } from "./ci-checkup.ts";
import { DEFAULT_MISS_JOBS, DEFAULT_TEST_LIMIT, WarmbuildTools } from "./definitions.ts";

const INSIGHT_JOBS = 60;
const SEARCH_JOBS = 200;
// Tenants whose repositories list_repositories reads from D1 at the same time.
const TENANT_READS_AT_ONCE = 4;

interface Stores {
  readonly access: Access["Service"];
  readonly reports: CiReports["Service"];
}

interface RepositoryParams {
  readonly repository: string;
}

interface CacheMissParams extends RepositoryParams {
  readonly target?: string | undefined;
  readonly jobs?: number | undefined;
}

interface TestsParams extends RepositoryParams {
  readonly kind: TestKind;
  readonly limit?: number | undefined;
}

const readFailed = () =>
  new ToolError({ message: "Warmbuild could not read the reports, try again" });

const noReports = (repository: string) =>
  new ToolError({
    message:
      `${repository} has no Warmbuild CI reports yet ` +
      "(list_repositories shows the ones that do)",
  });

// Reports keep GitHub's spelling of the name; agents may not.
const knownRepository = (stores: Stores, tenantId: string, repository: string) =>
  Effect.gen(function* () {
    const summaries = yield* stores.reports
      .repositories(tenantId)
      .pipe(Effect.mapError(readFailed));
    const lower = repository.toLowerCase();
    const known = summaries.find((summary) => summary.repository.toLowerCase() === lower);
    if (!known) return yield* noReports(repository);
    return known.repository;
  });

const recent = (stores: Stores, repository: string, limit: number) =>
  Effect.gen(function* () {
    const user = yield* CurrentUser;
    const tenantId = yield* stores.access.tenantOf(user, repository);
    const known = yield* knownRepository(stores, tenantId, repository);
    const rows = yield* stores.reports
      .recent(tenantId, known, limit)
      .pipe(Effect.mapError(readFailed));
    return { repository: known, rows };
  });

const isVisibleTo = (tenant: AccessibleTenant) => (summary: RepositorySummary) =>
  tenant.repositories === null || tenant.repositories.includes(summary.repository.toLowerCase());

const repositoryEntry = (tenant: AccessibleTenant) => (summary: RepositorySummary) => ({
  repository: summary.repository,
  account: tenant.login,
  reports: summary.reports,
  lastReportAt: new Date(summary.lastAt).toISOString(),
});

const visibleRepositories = (stores: Stores, tenant: AccessibleTenant) =>
  Effect.gen(function* () {
    const summaries = yield* stores.reports
      .repositories(tenant.id)
      .pipe(Effect.mapError(readFailed));
    return summaries.filter(isVisibleTo(tenant)).map(repositoryEntry(tenant));
  });

const listRepositories = (stores: Stores) =>
  Effect.gen(function* () {
    const user = yield* CurrentUser;
    const tenants = yield* stores.access.tenants(user);
    const perTenant = yield* Effect.forEach(
      tenants,
      (tenant) => visibleRepositories(stores, tenant),
      { concurrency: TENANT_READS_AT_ONCE },
    );
    const repositories = perTenant
      .flat()
      .toSorted((a, b) => b.lastReportAt.localeCompare(a.lastReportAt));
    return { repositories };
  });

const isFiltered = (filter: ReportFilter) =>
  filter.branch !== undefined || filter.pr !== undefined || filter.jobId !== undefined;

const describeFilter = (filter: ReportFilter) => {
  const parts = [
    filter.jobId === undefined ? undefined : `job ${filter.jobId}`,
    filter.branch === undefined ? undefined : `branch ${filter.branch}`,
    filter.pr === undefined ? undefined : `PR #${filter.pr}`,
  ];
  return parts.filter((part) => part !== undefined).join(", ");
};

const latestCiReport = (stores: Stores, params: RepositoryParams & ReportFilter) =>
  Effect.gen(function* () {
    const { repository, ...filter } = params;
    const limit = isFiltered(filter) ? SEARCH_JOBS : INSIGHT_JOBS;
    const { rows } = yield* recent(stores, repository, limit);
    const stored = pickReport(rows, filter);
    if (!stored) {
      return yield* new ToolError({
        message:
          `no CI report for ${describeFilter(filter)} ` +
          `in ${repository}'s last ${rows.length} jobs`,
      });
    }
    return ciReportView(stored, rows.slice(0, INSIGHT_JOBS));
  });

const whyCacheMiss = (stores: Stores, params: CacheMissParams) =>
  Effect.gen(function* () {
    const jobs = params.jobs ?? DEFAULT_MISS_JOBS;
    const { rows } = yield* recent(stores, params.repository, jobs);
    return cacheMissView(rows, params.target, jobs);
  });

const tests = (stores: Stores, params: TestsParams) =>
  Effect.gen(function* () {
    const { repository, rows } = yield* recent(stores, params.repository, INSIGHT_JOBS);
    const limit = params.limit ?? DEFAULT_TEST_LIMIT;
    return { repository, kind: params.kind, tests: testsView(rows, params.kind, limit) };
  });

const prTestSelection = (stores: Stores, params: RepositoryParams & { readonly pr: number }) =>
  Effect.gen(function* () {
    const { repository, pr } = params;
    const { rows } = yield* recent(stores, repository, SEARCH_JOBS);
    const view = selectionView(rows, pr);
    if (!view) {
      return yield* new ToolError({
        message:
          `no job with test selection for PR #${pr} in ${repository}'s last ${rows.length} jobs ` +
          "(selection runs when the Action has select-tests: true)",
      });
    }
    return view;
  });

const buildInsights = (stores: Stores, params: RepositoryParams) =>
  Effect.gen(function* () {
    const { repository, rows } = yield* recent(stores, params.repository, INSIGHT_JOBS);
    return insightsView(repository, rows);
  });

export const ToolsLive = WarmbuildTools.toLayer(
  Effect.gen(function* () {
    const access = yield* Access;
    const reports = yield* CiReports;
    const stores: Stores = { access, reports };
    return {
      list_repositories: () => listRepositories(stores),
      latest_ci_report: (params) => latestCiReport(stores, params),
      why_cache_miss: (params) => whyCacheMiss(stores, params),
      tests: (params) => tests(stores, params),
      pr_test_selection: (params) => prTestSelection(stores, params),
      build_insights: (params) => buildInsights(stores, params),
      ci_checkup: runCiCheckup,
    };
  }),
);
