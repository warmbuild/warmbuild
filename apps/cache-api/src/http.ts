import { NotFound } from "@warmbuild/api/web-api-errors";
import {
  BadBatch,
  CacheApi,
  CacheDisabled,
  CurrentSession,
  Limits,
  NotApproved,
  Protocol,
  QuotaExceeded,
  SessionAuth,
  Unauthorized,
  type SessionClaims,
} from "@warmbuild/api";
import { branchFailures } from "@warmbuild/api/branch-failures";
import { MAX_REPORT_BYTES } from "@warmbuild/api/ci-report";
import { insightsOf } from "@warmbuild/api/findings";
import { testHints } from "@warmbuild/api/selection-insights";
import { testStats } from "@warmbuild/api/test-stats";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { sha256Hex } from "@warmbuild/backend/crypto";
import { TestResults } from "@warmbuild/backend/test-results";
import {
  defaultRegions,
  ruleAllows,
  TenantDirectory,
  type TenantRecord,
} from "@warmbuild/backend/tenants";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { runBatch } from "./batch.ts";
import { WorkerEnv } from "./env.ts";
import { DefaultBranch } from "./github.ts";
import { ObjectStore, orderRegions } from "./object-store.ts";
import { Oidc } from "./oidc.ts";
import { Sessions } from "./sessions.ts";
import { Usage } from "./usage.ts";
import { Activation } from "./activation.ts";

// Only events that build code someone with write access put there may write. Others run
// untrusted code under a trusted ref: `pull_request_target`, `workflow_run` and `issue_comment`
// run on the default branch but are started by pull requests or by anyone who can comment, and a
// workflow that checks out the pull request's head would write its results under main's keys.
// An allowlist, so an event GitHub adds later starts read-only.
const WRITE_EVENTS = new Set(["push", "schedule", "workflow_dispatch", "merge_group"]);

const approved = (record: Option.Option<TenantRecord>, tenantId: string) =>
  Option.isNone(record)
    ? Effect.fail(new NotApproved({ tenant: tenantId, status: "unknown" }))
    : record.value.tenant.status !== "approved"
      ? Effect.fail(
          new NotApproved({
            tenant: record.value.tenant.login,
            status: record.value.tenant.status,
          }),
        )
      : Effect.succeed(record.value);

// Jobs the read routes look back over, as on the dashboard.
const INSIGHT_JOBS = 60;
const readFailed = () => new BadBatch({ message: "could not read the reports, try again" });
// Default-branch jobs a red job's failures are compared with: about the last week or two of
// merges on a busy repository, and still one cheap indexed read.
const BRANCH_FAILURE_JOBS = 30;

// A CI session reads its own repository; a token (a developer's Mac) names one of its tenant's.
const repositoryOf = (named: string | undefined) =>
  Effect.gen(function* () {
    const session = yield* CurrentSession;
    const repository = session.repository || named;
    if (!repository) return yield* new BadBatch({ message: "name a repository" });
    if (!mayRead(session, repository))
      return yield* new BadBatch({ message: `this token does not read ${repository}` });
    return repository;
  });

// A token limited to some repositories reads only their reports.
const mayRead = (session: SessionClaims, repository: string) =>
  !session.repositories || session.repositories.includes(repository.toLowerCase());

const storeFailure = () => new Unauthorized({ message: "tenant directory unavailable, try again" });

export const SessionAuthLive = Layer.effect(
  SessionAuth,
  Effect.gen(function* () {
    const env = yield* WorkerEnv;
    const sessions = yield* Sessions;
    const tenants = yield* TenantDirectory;
    return SessionAuth.of({
      bearer: (httpEffect, { credential }) =>
        Effect.gen(function* () {
          if (env.CACHE_DISABLED === "1") return yield* new CacheDisabled();
          const claims = yield* sessions.verify(Redacted.value(credential));
          if (!claims) return yield* new Unauthorized({ message: "invalid or expired session" });
          const record = yield* tenants.get(claims.tenantId).pipe(Effect.mapError(storeFailure));
          const tenant = yield* approved(record, claims.tenantId);
          const over = tenant.tenant.over_quota;
          if (over === "egress" || over === "ops") return yield* new QuotaExceeded({ quota: over });
          return yield* Effect.provideService(httpEffect, CurrentSession, claims);
        }),
    });
  }),
);

const HealthLive = HttpApiBuilder.group(CacheApi, "health", (handlers) =>
  handlers.handle("health", () => Effect.succeed({ service: "warmbuild-cache-api", status: "ok" })),
);

const SessionLive = HttpApiBuilder.group(
  CacheApi,
  "session",
  Effect.fn(function* (handlers) {
    const env = yield* WorkerEnv;
    const oidc = yield* Oidc;
    const sessions = yield* Sessions;
    const tenants = yield* TenantDirectory;
    const defaultBranch = yield* DefaultBranch;
    const usage = yield* Usage;
    const activation = yield* Activation;

    const issue = (claims: Omit<SessionClaims, "expiresAt">, tokenExpiresAt?: number | null) =>
      Effect.gen(function* () {
        const expiresAt = Math.min(
          Date.now() + Limits.sessionSeconds * 1000,
          tokenExpiresAt ?? Number.POSITIVE_INFINITY,
        );
        const full: SessionClaims = { ...claims, expiresAt };
        yield* usage.record({
          kind: "session",
          ...claims,
          pool: claims.pool ?? "standard",
          counters: {},
        });
        return {
          token: yield* sessions.sign(full),
          expiresAt,
          tenantId: claims.tenantId,
          tenant: claims.tenant,
          canWrite: claims.canWrite,
        };
      });

    return handlers.handle("exchange", ({ payload }) =>
      Effect.gen(function* () {
        if (env.CACHE_DISABLED === "1") return yield* new CacheDisabled();
        if (payload.kind === "oidc") {
          const claims = yield* oidc
            .verify(payload.token)
            .pipe(
              Effect.mapError(
                (e) => new Unauthorized({ message: `OIDC token rejected: ${e.reason}` }),
              ),
            );
          const record = yield* tenants
            .get(claims.repository_owner_id)
            .pipe(Effect.mapError(storeFailure));
          const { tenant, rules } = yield* approved(record, claims.repository_owner);
          const branch = yield* defaultBranch.get(claims.repository, tenant.installation_id);
          const canWrite =
            WRITE_EVENTS.has(claims.event_name) &&
            ruleAllows(rules, claims.repository, claims.ref, branch);
          yield* activation.mark(tenant.id, "first_ci_session");
          return yield* issue({
            tenantId: tenant.id,
            tenant: tenant.login,
            subject: claims.sub,
            repository: claims.repository,
            ref: claims.ref,
            event: claims.event_name,
            build: `${claims.repository}/${claims.run_id}/${claims.run_attempt}`,
            canWrite,
            pool: claims.repository_visibility === "public" ? "open-source" : "standard",
          });
        }
        const hash = yield* Effect.promise(() => sha256Hex(payload.token));
        const token = yield* tenants.tokenByHash(hash).pipe(Effect.mapError(storeFailure));
        const now = Date.now();
        if (
          Option.isNone(token) ||
          token.value.revoked_at !== null ||
          (token.value.expires_at !== null && token.value.expires_at < now)
        ) {
          return yield* new Unauthorized({ message: "unknown, revoked or expired API token" });
        }
        const record = yield* tenants
          .get(token.value.tenant_id)
          .pipe(Effect.mapError(storeFailure));
        const { tenant } = yield* approved(record, token.value.tenant_id);
        // A developer's token reads while GitHub (checked daily) or an invite still grants a
        // repository and no admin revoked them; it never writes.
        if (
          yield* tenants
            .isBlocked(tenant.id, token.value.user_id)
            .pipe(Effect.mapError(storeFailure))
        ) {
          return yield* new Unauthorized({
            message: `an admin of ${tenant.login} revoked your access`,
          });
        }
        let repositories: ReadonlyArray<string> | undefined;
        if (token.value.scope === "repositories") {
          const live = yield* tenants
            .repositoriesOf(tenant.id, token.value.user_id)
            .pipe(Effect.mapError(storeFailure));
          if (live.length === 0) {
            return yield* new Unauthorized({
              message: `your access to ${tenant.login}'s repositories ended (GitHub access, invite or revoked); run warmbuild login`,
            });
          }
          if (!live.includes("*")) repositories = live;
        }
        yield* tenants.touchToken(token.value.id).pipe(Effect.ignore);
        return yield* issue(
          {
            tenantId: tenant.id,
            tenant: tenant.login,
            subject: `token:${token.value.id}`,
            repository: "",
            ref: "",
            build: `token:${token.value.id}/${now}`,
            canWrite: token.value.can_write === 1 && token.value.scope !== "repositories",
            ...(repositories ? { repositories } : {}),
          },
          token.value.expires_at,
        );
      }),
    );
  }),
);

const CacheLive = HttpApiBuilder.group(
  CacheApi,
  "cache",
  Effect.fn(function* (handlers) {
    const tenants = yield* TenantDirectory;
    const usage = yield* Usage;
    const store = yield* ObjectStore;
    const reports = yield* CiReports;
    const testResults = yield* TestResults;
    const activation = yield* Activation;
    const defaultBranch = yield* DefaultBranch;
    // GitHub's answer through the tenant's installation, else the branch the job named.
    const defaultBranchOf = (tenantId: string, repository: string, named: string | undefined) =>
      Effect.gen(function* () {
        const record = yield* tenants.get(tenantId).pipe(Effect.orElseSucceed(() => Option.none()));
        const installation = Option.isSome(record) ? record.value.tenant.installation_id : null;
        const fromGitHub = yield* defaultBranch.get(repository, installation);
        return fromGitHub ?? named ?? null;
      });
    const event = (
      session: SessionClaims,
      kind: "batch" | "build",
      counters: Parameters<typeof usage.record>[0]["counters"],
    ) =>
      usage.record({
        kind,
        tenantId: session.tenantId,
        repository: session.repository,
        ref: session.ref,
        build: session.build,
        subject: session.subject,
        pool: session.pool ?? "standard",
        counters,
      });
    return handlers
      .handle("batch", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          if (payload.length > Limits.maxRequestBytes)
            return yield* new BadBatch({ message: "batch too large" });
          const ops = yield* Effect.try({
            try: () => Protocol.decodeBatch(payload),
            catch: (e) => new BadBatch({ message: String(e instanceof Error ? e.message : e) }),
          });
          if (ops.length > Limits.maxOpsPerBatch)
            return yield* new BadBatch({ message: "too many operations" });
          const record = yield* tenants
            .get(session.tenantId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          const storageFull = Option.isSome(record) && record.value.tenant.over_quota === "storage";
          const request = yield* HttpServerRequest.HttpServerRequest;
          const raw = request.source as Request & { cf?: { continent?: string } };
          const regions = Option.isSome(record) ? record.value.tenant.regions : defaultRegions;
          const scope = {
            tenantId: session.tenantId,
            regions: orderRegions(regions, raw.cf?.continent),
          };
          const started = Date.now();
          const outcome = yield* runBatch(session, scope, ops, { storageFull }).pipe(
            Effect.provideService(ObjectStore, store),
          );
          yield* event(session, "batch", { ...outcome.counters, durationMs: Date.now() - started });
          const c = outcome.counters;
          if (c.kvPuts + c.bundlePuts > c.invalid)
            yield* activation.mark(session.tenantId, "first_write");
          if (c.kvHits + c.bundleHits > 0) yield* activation.mark(session.tenantId, "first_hit");
          return Protocol.encodeResults(outcome.results);
        }),
      )
      .handle("report", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          yield* event(session, "build", {
            hits: payload.hits,
            misses: payload.misses,
            durationMs: payload.durationMs,
            r2Reads: payload.remoteReads,
            r2Writes: payload.remoteWrites,
            bytesOut: payload.bytesDown,
            bytesIn: payload.bytesUp,
          });
          // A pull request's build that took at least half its compile results from the cache.
          if (
            session.ref.startsWith("refs/pull/") &&
            payload.hits > 0 &&
            payload.hits >= payload.misses
          ) {
            yield* activation.mark(session.tenantId, "first_warm_pr");
          }
        }),
      )
      .handle("ciReport", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          // Reports belong to a repository, which only a CI session names.
          if (!session.repository)
            return yield* new BadBatch({ message: "CI reports come from GitHub Actions jobs" });
          if (JSON.stringify(payload).length > MAX_REPORT_BYTES)
            return yield* new BadBatch({ message: "report too large" });
          // The run and the event are what GitHub signed, not what the job says: a pull request's
          // job cannot pass for a push, which the selection hints and summaries read.
          const [runId, runAttempt] = session.build.split("/").slice(-2);
          const report = {
            ...payload,
            job: {
              ...payload.job,
              ...(runId && /^\d+$/.test(runId)
                ? { runId, runAttempt: Number(runAttempt) || payload.job.runAttempt }
                : {}),
              ...(session.event ? { event: session.event } : {}),
            },
          };
          yield* reports
            .save({
              tenantId: session.tenantId,
              repository: session.repository,
              ref: session.ref,
              build: session.build,
              report,
            })
            .pipe(
              Effect.mapError(
                () => new BadBatch({ message: "could not store the report, try again" }),
              ),
            );
          yield* testResults
            .record(
              {
                tenantId: session.tenantId,
                repository: session.repository,
                ref: session.ref,
                trusted: session.canWrite,
              },
              report,
            )
            .pipe(
              Effect.mapError(
                () =>
                  new BadBatch({ message: "could not record the passed test targets, try again" }),
              ),
            );
        }),
      )
      .handle("testResults", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          if (!session.repository)
            return yield* new BadBatch({ message: "test results belong to GitHub Actions jobs" });
          const results = yield* testResults
            .lookup(
              {
                tenantId: session.tenantId,
                repository: session.repository,
                ref: session.ref,
                trusted: session.canWrite,
              },
              payload.keys,
            )
            .pipe(Effect.mapError(readFailed));
          return { results };
        }),
      )
      .handle("testHints", ({ query }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          // A CI session reads its own repository; a token (a developer's Mac) names one of its tenant's.
          const repository = session.repository || query.repository;
          if (!repository) return yield* new BadBatch({ message: "name a repository" });
          if (!mayRead(session, repository)) return testHints([]);
          const rows = yield* reports
            .recent(session.tenantId, repository, 40)
            .pipe(
              Effect.mapError(
                () => new BadBatch({ message: "could not read the reports, try again" }),
              ),
            );
          return testHints(rows.map((r) => r.report));
        }),
      )
      .handle("branchFailures", ({ query }) =>
        Effect.gen(function* () {
          const repository = yield* repositoryOf(query.repository);
          const session = yield* CurrentSession;
          const branch = yield* defaultBranchOf(session.tenantId, repository, query.branch);
          if (!branch) return { branch: null, failures: [] };
          const rows = yield* reports
            .recentOnRef(session.tenantId, repository, `refs/heads/${branch}`, BRANCH_FAILURE_JOBS)
            .pipe(Effect.mapError(readFailed));
          return { branch, failures: branchFailures(rows) };
        }),
      )
      .handle("repositories", () =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const all = yield* reports
            .repositories(session.tenantId)
            .pipe(Effect.mapError(readFailed));
          return session.repository
            ? all.filter((r) => r.repository === session.repository)
            : all.filter((r) => mayRead(session, r.repository));
        }),
      )
      .handle("insights", ({ query }) =>
        Effect.gen(function* () {
          const repository = yield* repositoryOf(query.repository);
          const session = yield* CurrentSession;
          const rows = yield* reports
            .recent(session.tenantId, repository, query.limit ?? INSIGHT_JOBS)
            .pipe(Effect.mapError(readFailed));
          return insightsOf(repository, rows);
        }),
      )
      .handle("ciReportById", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const row = yield* reports
            .get(session.tenantId, params.id)
            .pipe(Effect.mapError(readFailed));
          if (
            !row ||
            (session.repository && row.repository !== session.repository) ||
            !mayRead(session, row.repository)
          )
            return yield* new NotFound({ message: `no report ${params.id}` });
          return row;
        }),
      )
      .handle("tests", ({ query }) =>
        Effect.gen(function* () {
          const repository = yield* repositoryOf(query.repository);
          const session = yield* CurrentSession;
          const rows = yield* reports
            .recent(session.tenantId, repository, INSIGHT_JOBS)
            .pipe(Effect.mapError(readFailed));
          return testStats(rows, query.kind, query.limit ?? 30);
        }),
      );
  }),
);

export const ApiLive = HttpApiBuilder.layer(CacheApi).pipe(
  Layer.provide([HealthLive, SessionLive, CacheLive]),
  Layer.provide(SessionAuthLive),
);
