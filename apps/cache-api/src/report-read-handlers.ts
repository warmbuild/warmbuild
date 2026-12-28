import { BadBatch, CurrentSession, type SessionClaims } from "@warmbuild/api";
import { branchFailures } from "@warmbuild/api/branch-failures";
import { insightsOf } from "@warmbuild/api/findings/findings";
import { passingPushes, testHints } from "@warmbuild/api/selection-insights";
import { testStats, type TestKind } from "@warmbuild/api/test-stats";
import { NotFound } from "@warmbuild/api/web-api/errors";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { TenantDirectory } from "@warmbuild/backend/tenants";
import { Effect, Option } from "effect";
import { DefaultBranch } from "./github.ts";

const INSIGHT_JOBS = 60;
const HINT_JOBS = 40;
const PULL_REQUEST_JOBS = 60;
const DEFAULT_TEST_STATS = 30;
const TEST_STATS_JOBS = 60;
const BRANCH_FAILURE_JOBS = 30;

const readFailed = () => new BadBatch({ message: "could not read the reports, try again" });

const mayRead = (session: SessionClaims, repository: string) =>
  !session.repositories || session.repositories.includes(repository.toLowerCase());

const repositoryOf = (named: string | undefined) =>
  Effect.gen(function* () {
    const session = yield* CurrentSession;
    const repository = session.repository || named;
    if (!repository) return yield* new BadBatch({ message: "name a repository" });
    if (!mayRead(session, repository))
      return yield* new BadBatch({ message: `this token does not read ${repository}` });
    return repository;
  });

export const makeReportReadHandlers = Effect.gen(function* () {
  const tenants = yield* TenantDirectory;
  const reports = yield* CiReports;
  const defaultBranch = yield* DefaultBranch;

  const defaultBranchOf = (tenantId: string, repository: string, named: string | undefined) =>
    Effect.gen(function* () {
      const record = yield* tenants.get(tenantId).pipe(Effect.orElseSucceed(() => Option.none()));
      const installation = Option.isSome(record) ? record.value.tenant.installation_id : null;
      const fromGitHub = yield* defaultBranch.get(repository, installation);
      return fromGitHub ?? named ?? null;
    });

  const hints = (named: string | undefined, pr: number | undefined) =>
    Effect.gen(function* () {
      const session = yield* CurrentSession;
      const repository = session.repository || named;
      if (!repository) return yield* new BadBatch({ message: "name a repository" });
      if (!mayRead(session, repository)) return testHints([]);
      const rows = yield* reports
        .recent(session.tenantId, repository, HINT_JOBS)
        .pipe(Effect.mapError(readFailed));
      const hinted = testHints(rows.map((row) => row.report));
      if (pr === undefined) return hinted;
      const pushes = yield* reports
        .recentForPullRequest(session.tenantId, repository, pr, PULL_REQUEST_JOBS)
        .pipe(Effect.mapError(readFailed));
      return { ...hinted, baselines: passingPushes(pushes.map((row) => row.report)) };
    });

  const failuresOnDefaultBranch = (named: string | undefined, branchNamed: string | undefined) =>
    Effect.gen(function* () {
      const repository = yield* repositoryOf(named);
      const session = yield* CurrentSession;
      const branch = yield* defaultBranchOf(session.tenantId, repository, branchNamed);
      if (!branch) return { branch: null, failures: [] };
      const rows = yield* reports
        .recentOnRef(session.tenantId, repository, `refs/heads/${branch}`, BRANCH_FAILURE_JOBS)
        .pipe(Effect.mapError(readFailed));
      return { branch, failures: branchFailures(rows) };
    });

  const repositories = Effect.gen(function* () {
    const session = yield* CurrentSession;
    const all = yield* reports.repositories(session.tenantId).pipe(Effect.mapError(readFailed));
    return session.repository
      ? all.filter((row) => row.repository === session.repository)
      : all.filter((row) => mayRead(session, row.repository));
  });

  const insights = (named: string | undefined, limit: number | undefined) =>
    Effect.gen(function* () {
      const repository = yield* repositoryOf(named);
      const session = yield* CurrentSession;
      const rows = yield* reports
        .recent(session.tenantId, repository, limit ?? INSIGHT_JOBS)
        .pipe(Effect.mapError(readFailed));
      return insightsOf(repository, rows);
    });

  const reportById = (id: number) =>
    Effect.gen(function* () {
      const session = yield* CurrentSession;
      const row = yield* reports.get(session.tenantId, id).pipe(Effect.mapError(readFailed));
      if (
        !row ||
        (session.repository && row.repository !== session.repository) ||
        !mayRead(session, row.repository)
      )
        return yield* new NotFound({ message: `no report ${id}` });
      return row;
    });

  const tests = (named: string | undefined, kind: TestKind, limit: number | undefined) =>
    Effect.gen(function* () {
      const repository = yield* repositoryOf(named);
      const session = yield* CurrentSession;
      const rows = yield* reports
        .recent(session.tenantId, repository, TEST_STATS_JOBS)
        .pipe(Effect.mapError(readFailed));
      return testStats(rows, kind, limit ?? DEFAULT_TEST_STATS);
    });

  return { hints, failuresOnDefaultBranch, repositories, insights, reportById, tests };
});
