import {
  ChooseTenant,
  CSRF_HEADER,
  CurrentUser,
  Forbidden,
  Invalid,
  NotFound,
  SignedOut,
  UserAuth,
  WebApi,
  type UserClaims,
} from "@warmbuild/api";
import { Findings, type CiReport } from "@warmbuild/api";
import { CiReports } from "@warmbuild/backend/CiReports";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { WebEnv } from "./env.ts";
import { GitHub } from "./GitHub.ts";
import { verifySession } from "./Sessions.ts";
import { Store, tenantView } from "./Store.ts";
import { UsageStats } from "./UsageStats.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CLI_TOKEN_DAYS = 90;
const GiB = 1024 ** 3;

const storeDown = Effect.die;
const INSIGHT_JOBS = 60;

const jobRow = (id: number, createdAt: number, r: CiReport) => {
  const sum = (xs: ReadonlyArray<number>) => xs.reduce((a, b) => a + b, 0);
  return {
    id,
    createdAt,
    workflow: r.job.workflow,
    job: r.job.job,
    runId: r.job.runId,
    runAttempt: r.job.runAttempt,
    ref: r.job.ref,
    sha: r.job.sha,
    event: r.job.event,
    pr: r.job.pr,
    wallMs: r.finishedAt - r.startedAt,
    split: Findings.timeSplit(r),
    cacheHits: sum(r.builds.map((b) => b.cacheHits)),
    cacheMisses: sum(r.builds.map((b) => b.cacheMisses)),
    passed: sum(r.tests.map((t) => t.passed)),
    failed: sum(r.tests.map((t) => t.failed)),
    flaky: sum(r.tests.map((t) => t.flaky)),
  };
};

export const insightsOf = (repository: string, rows: ReadonlyArray<{ readonly id: number; readonly createdAt: number; readonly report: CiReport }>) => {
  const jobs = rows.map((r) => jobRow(r.id, r.createdAt, r.report));
  const split = Object.fromEntries(Findings.SplitKeys.map((k) => [k, Math.round(Findings.median(jobs.map((j) => j.split[k] ?? 0)))]));
  return {
    repository,
    jobs,
    split,
    findings: Findings.findings(rows.map((r) => r.report)),
    latest: rows[0]?.report ?? null,
  };
};

export const DEFAULT_ACTION_REF = "mikitahimpel/warmbuild-action@v1";
const actionRef = (env: { readonly ACTION_REF?: string }) => env.ACTION_REF || DEFAULT_ACTION_REF;

export const UserAuthLive = Layer.effect(
  UserAuth,
  Effect.gen(function* () {
    const env = yield* WebEnv;
    return UserAuth.of({
      cookie: (httpEffect, { credential }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (!SAFE_METHODS.has(request.method) && request.headers[CSRF_HEADER] !== "1") {
            return yield* new Forbidden({ message: `missing ${CSRF_HEADER} header` });
          }
          const claims = yield* Effect.promise(() => verifySession(env.SESSION_SECRET, Redacted.value(credential)));
          if (!claims) return yield* new SignedOut();
          return yield* Effect.provideService(httpEffect, CurrentUser, claims);
        }),
    });
  }),
);

const tenantFor = (store: Store["Service"], user: UserClaims, tenantId: string) =>
  Effect.gen(function* () {
    const access = yield* store.access(user, tenantId).pipe(Effect.catch(storeDown));
    if (Option.isNone(access)) return yield* new NotFound({ message: "no such tenant" });
    return access.value;
  });

const requireTenantAdmin = (role: "admin" | "member", what: string) =>
  role === "admin" ? Effect.void : Effect.fail(new Forbidden({ message: `only an admin of the account can ${what}` }));

const validRule = (r: { repository: string; ref: string }) =>
  /^[A-Za-z0-9_.*-]+\/[A-Za-z0-9_.*-]+$|^\*$/.test(r.repository) && (r.ref === "@default" || /^refs\/[A-Za-z0-9_./*-]+$/.test(r.ref));

const AccountLive = HttpApiBuilder.group(
  WebApi,
  "account",
  Effect.fn(function* (handlers) {
    const env = yield* WebEnv;
    const store = yield* Store;
    const stats = yield* UsageStats;
    const reports = yield* CiReports;
    return handlers
      .handle("me", () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const tenants = yield* store.tenantsOf(user.userId).pipe(Effect.catch(storeDown));
          return {
            user: { id: user.userId, login: user.login, avatarUrl: `https://avatars.githubusercontent.com/u/${user.userId}?v=4` },
            isAdmin: user.isAdmin,
            tenants,
            installUrl: env.GITHUB_APP_SLUG ? `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new` : null,
            cacheUrl: env.CACHE_URL,
            actionRef: actionRef(env),
          };
        }),
      )
      .handle("tenant", ({ params }) => Effect.gen(function* () {
        const { tenant } = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
        return tenantView(tenant);
      }))
      .handle("tokens", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return yield* store.tokens(params.tenantId).pipe(Effect.catch(storeDown));
        }),
      )
      .handle("createToken", ({ params, payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { role } = yield* tenantFor(store, user, params.tenantId);
          if (payload.canWrite) yield* requireTenantAdmin(role, "create write tokens");
          const expiresAt = payload.expiresInDays === null ? null : Date.now() + payload.expiresInDays * 86_400_000;
          return yield* store
            .createToken(params.tenantId, user.userId, { name: payload.name, canWrite: payload.canWrite, expiresAt })
            .pipe(Effect.catch(storeDown));
        }),
      )
      .handle("revokeToken", ({ params }) =>
        Effect.gen(function* () {
          const { role } = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          yield* requireTenantAdmin(role, "revoke tokens");
          const done = yield* store.revokeToken(params.tenantId, params.tokenId).pipe(Effect.catch(storeDown));
          if (!done) return yield* new NotFound({ message: "no such token" });
        }),
      )
      .handle("rules", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return { rules: yield* store.rules(params.tenantId).pipe(Effect.catch(storeDown)) };
        }),
      )
      .handle("setRules", ({ params, payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { role } = yield* tenantFor(store, user, params.tenantId);
          yield* requireTenantAdmin(role, "change write rules");
          const bad = payload.rules.find((r) => !validRule(r));
          if (bad) return yield* new Invalid({ message: `bad rule ${bad.repository} ${bad.ref}: use owner/repo globs and refs/… or @default` });
          yield* store.setRules(params.tenantId, payload.rules).pipe(Effect.catch(storeDown));
          if (user.isAdmin) {
            yield* store.audit({ adminId: user.userId, action: "set-rules", tenantId: params.tenantId, detail: payload }).pipe(Effect.catch(storeDown));
          }
          return { rules: payload.rules };
        }),
      )
      .handle("stats", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return yield* stats.forTenant(params.tenantId, 30);
        }),
      )
      .handle("repositories", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return yield* reports.repositories(params.tenantId).pipe(Effect.catch(storeDown));
        }),
      )
      .handle("insights", ({ params, query }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          const rows = yield* reports.recent(params.tenantId, query.repository, INSIGHT_JOBS).pipe(Effect.catch(storeDown));
          return insightsOf(query.repository, rows);
        }),
      );
  }),
);

const requireAdmin = Effect.gen(function* () {
  const user = yield* CurrentUser;
  if (!user.isAdmin) return yield* new Forbidden({ message: "admins only" });
  return user;
});

const AdminLive = HttpApiBuilder.group(
  WebApi,
  "admin",
  Effect.fn(function* (handlers) {
    const store = yield* Store;
    return handlers
      .handle("tenants", () => requireAdmin.pipe(Effect.andThen(store.allTenants.pipe(Effect.catch(storeDown)))))
      .handle("setStatus", ({ params, payload }) =>
        Effect.gen(function* () {
          const admin = yield* requireAdmin;
          const tenant = yield* store.setStatus(params.tenantId, payload.status).pipe(Effect.catch(storeDown));
          if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
          yield* store.audit({ adminId: admin.userId, action: `status:${payload.status}`, tenantId: params.tenantId, detail: { login: tenant.value.login } }).pipe(Effect.catch(storeDown));
          return tenantView(tenant.value);
        }),
      )
      .handle("setQuotas", ({ params, payload }) =>
        Effect.gen(function* () {
          const admin = yield* requireAdmin;
          const values = [payload.storageBytes, payload.egressBytes, payload.ops];
          if (values.some((v) => !Number.isFinite(v) || v < 0 || v > 1e6 * GiB)) return yield* new Invalid({ message: "quotas must be between 0 and 1 PiB" });
          const tenant = yield* store.setQuotas(params.tenantId, payload).pipe(Effect.catch(storeDown));
          if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
          yield* store.audit({ adminId: admin.userId, action: "set-quotas", tenantId: params.tenantId, detail: payload }).pipe(Effect.catch(storeDown));
          return tenantView(tenant.value);
        }),
      )
      .handle("audit", () =>
        requireAdmin.pipe(
          Effect.andThen(store.auditLog(200).pipe(Effect.catch(storeDown))),
          Effect.map((rows) => rows.map((r) => ({ id: r.id, at: r.at, adminId: r.admin_id, action: r.action, tenantId: r.tenant_id, detail: r.detail }))),
        ),
      );
  }),
);

const CliLive = HttpApiBuilder.group(
  WebApi,
  "cli",
  Effect.fn(function* (handlers) {
    const env = yield* WebEnv;
    const store = yield* Store;
    const github = yield* GitHub;
    return handlers
      .handle("config", () => Effect.succeed({ githubClientId: env.GITHUB_CLIENT_ID || null, cacheUrl: env.CACHE_URL, actionRef: actionRef(env) }))
      .handle("login", ({ payload }) =>
        Effect.gen(function* () {
          const user = yield* github.user(payload.githubToken).pipe(Effect.mapError(() => new SignedOut()));
          const memberships = yield* membershipsOf(payload.githubToken).pipe(Effect.provideService(GitHub, github), Effect.mapError(() => new SignedOut()));
          yield* store.signIn(user, memberships).pipe(Effect.catch(storeDown));
          const tenants = memberships.map((m) => m.installation.account);
          const chosen = payload.tenant ? tenants.find((t) => t.login.toLowerCase() === payload.tenant!.toLowerCase()) : tenants.length === 1 ? tenants[0] : undefined;
          if (!chosen) {
            if (tenants.length === 0) return yield* new Forbidden({ message: "install the Warmbuild GitHub App on your account or organisation first" });
            return yield* new ChooseTenant({ tenants: tenants.map((t) => t.login) });
          }
          const expiresAt = Date.now() + CLI_TOKEN_DAYS * 86_400_000;
          const created = yield* store
            .createToken(chosen.id, user.id, { name: payload.name ?? `warmbuild login (${user.login})`, canWrite: false, expiresAt })
            .pipe(Effect.catch(storeDown));
          return { token: created.token, tenant: chosen.login, expiresAt };
        }),
      );
  }),
);

// The installations a user can see, with their role on each account.
export const membershipsOf = (token: string) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const user = yield* github.user(token);
    const installations = yield* github.installations(token);
    return yield* Effect.forEach(
      installations,
      (installation) =>
        Effect.gen(function* () {
          if (installation.account.type === "User") return { installation, role: installation.account.id === user.id ? ("admin" as const) : ("member" as const) };
          const role = yield* github.orgRole(token, installation.account.login);
          return { installation, role: role ?? ("member" as const) };
        }),
      { concurrency: 4 },
    );
  });

export const ApiLive = HttpApiBuilder.layer(WebApi).pipe(Layer.provide([AccountLive, AdminLive, CliLive]), Layer.provide(UserAuthLive));
