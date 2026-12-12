import {
  ChooseTenant,
  type Developer,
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
import { Findings } from "@warmbuild/api";
import { CiReports } from "@warmbuild/backend/ci-reports";
import { markMilestone, recordEvent } from "@warmbuild/backend/events";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { cacheFill, fillCache } from "./cache-fill.ts";
import { githubRepositories, openSetupPullRequest, repositoryWorkflows } from "./ci-setup.ts";
import { WebEnv } from "./env.ts";
import { GitHub, GitHubApp } from "./github.ts";
import { growth, GrowthSource } from "./growth.ts";
import { SqlClient } from "effect/sql";
import {
  CODE,
  InviteLinks,
  linkStatus,
  linkView,
  normalizeCode,
  redeemInviteLink,
} from "./invite-links.ts";
import { cookieOf, INVITE_COOKIE, verifyInvite, verifySession } from "./sessions.ts";
import { Store, tenantView } from "./store.ts";
import { checkRepositories } from "./team-access.ts";
import { TeamRequests, teamRequestView } from "./team-requests.ts";
import { type TeamRows, TeamStore } from "./team-store.ts";
import { type SubjectStats, UsageStats } from "./usage-stats.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CLI_TOKEN_DAYS = 90;
const GiB = 1024 ** 3;

const storeDown = Effect.die;
// The Growth page lists the latest requests; older ones stay in D1.
const ADMIN_TEAM_REQUESTS = 50;
const INSIGHT_JOBS = 60;

export const DEFAULT_ACTION_REF = "warmbuild/action@v1";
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
          const claims = yield* Effect.promise(() =>
            verifySession(env.SESSION_SECRET, Redacted.value(credential)),
          );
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
  role === "admin"
    ? Effect.void
    : Effect.fail(new Forbidden({ message: `only an admin of the account can ${what}` }));

const validRule = (r: { repository: string; ref: string }) =>
  /^[A-Za-z0-9_.*-]+\/[A-Za-z0-9_.*-]+$|^\*$/.test(r.repository) &&
  (r.ref === "@default" || /^refs\/[A-Za-z0-9_./*-]+$/.test(r.ref));

const AccountLive = HttpApiBuilder.group(
  WebApi,
  "account",
  Effect.fn(function* (handlers) {
    const env = yield* WebEnv;
    const store = yield* Store;
    const stats = yield* UsageStats;
    const reports = yield* CiReports;
    const team = yield* TeamStore;
    const links = yield* InviteLinks;
    const app = yield* GitHubApp;
    // The still-active invite link named by this browser's invite cookie (Routes.inviteVisit).
    const inviteOfRequest = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const invite = yield* Effect.promise(() =>
        verifyInvite(env.SESSION_SECRET, cookieOf(request.headers.cookie, INVITE_COOKIE)),
      );
      if (!invite) return undefined;
      const link = yield* links.byCode(invite.code).pipe(Effect.orElseSucceed(() => Option.none()));
      return Option.isSome(link) && linkStatus(link.value) === "active" ? link.value : undefined;
    });
    return handlers
      .handle("team", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          const rows = yield* team.team(params.tenantId).pipe(Effect.catch(storeDown));
          const subjects = yield* stats.bySubject(params.tenantId, 30);
          return {
            statsAvailable: subjects !== undefined,
            developers: teamView(rows, subjects ?? []),
          };
        }),
      )
      .handle("revokeDeveloper", ({ params }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { role } = yield* tenantFor(store, user, params.tenantId);
          yield* requireTenantAdmin(role, "revoke developers");
          if (params.userId === user.userId)
            return yield* new Forbidden({ message: "you cannot revoke yourself" });
          const target = yield* store
            .access({ userId: params.userId, isAdmin: false }, params.tenantId)
            .pipe(Effect.catch(storeDown));
          if (Option.isSome(target) && target.value.role === "admin")
            return yield* new Forbidden({
              message:
                "an admin of the account cannot be revoked here; change their role on GitHub",
            });
          const done = yield* team
            .block(params.tenantId, params.userId, user.userId)
            .pipe(Effect.catch(storeDown));
          if (!done) return yield* new NotFound({ message: "no such developer" });
          yield* store
            .audit({
              adminId: user.userId,
              action: "team:revoke",
              tenantId: params.tenantId,
              detail: { userId: params.userId },
            })
            .pipe(Effect.catch(storeDown));
        }),
      )
      .handle("restoreDeveloper", ({ params }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { role } = yield* tenantFor(store, user, params.tenantId);
          yield* requireTenantAdmin(role, "restore developers");
          const done = yield* team
            .unblock(params.tenantId, params.userId)
            .pipe(Effect.catch(storeDown));
          if (!done) return yield* new NotFound({ message: "that developer is not revoked" });
          yield* store
            .audit({
              adminId: user.userId,
              action: "team:restore",
              tenantId: params.tenantId,
              detail: { userId: params.userId },
            })
            .pipe(Effect.catch(storeDown));
        }),
      )
      .handle("invites", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return yield* team.invites(params.tenantId).pipe(Effect.catch(storeDown));
        }),
      )
      .handle("createInvite", ({ params, payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { role, tenant } = yield* tenantFor(store, user, params.tenantId);
          yield* requireTenantAdmin(role, "create invite links");
          const repository = payload.repository.trim().toLowerCase();
          const [owner] = repository.split("/");
          if (
            repository !== "*" &&
            (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repository) ||
              owner !== tenant.login.toLowerCase())
          ) {
            return yield* new Invalid({
              message: `name one of ${tenant.login}'s repositories as ${tenant.login}/name, or * for all of them`,
            });
          }
          const created = yield* team
            .createInvite(params.tenantId, user.userId, {
              repository,
              note: payload.note.trim(),
              expiresAt: Date.now() + payload.expiresInDays * 86_400_000,
            })
            .pipe(Effect.catch(storeDown));
          yield* store
            .audit({
              adminId: user.userId,
              action: "invite:create",
              tenantId: params.tenantId,
              detail: { id: created.invite.id, repository },
            })
            .pipe(Effect.catch(storeDown));
          // The code travels in the fragment, so it never reaches a server log.
          return { url: `${env.PUBLIC_URL}/app/#/invite/${created.code}`, invite: created.invite };
        }),
      )
      .handle("revokeInvite", ({ params }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { role } = yield* tenantFor(store, user, params.tenantId);
          yield* requireTenantAdmin(role, "revoke invite links");
          const done = yield* team
            .revokeInvite(params.tenantId, params.inviteId)
            .pipe(Effect.catch(storeDown));
          if (!done) return yield* new NotFound({ message: "no such invite" });
          yield* store
            .audit({
              adminId: user.userId,
              action: "invite:revoke",
              tenantId: params.tenantId,
              detail: { id: params.inviteId },
            })
            .pipe(Effect.catch(storeDown));
        }),
      )
      .handle("redeemInvite", ({ payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const found = yield* team
            .redeem(payload.code.trim(), user.userId)
            .pipe(Effect.catch(storeDown));
          if (Option.isNone(found))
            return yield* new NotFound({
              message: "this invite link expired, was revoked or is not valid; ask for a new one",
            });
          if (found.value.blocked)
            return yield* new Forbidden({
              message: `an admin of ${found.value.tenant} revoked your access`,
            });
          return {
            tenant: found.value.tenant,
            repository: found.value.repository,
            expiresAt: found.value.expiresAt,
            webUrl: env.PUBLIC_URL,
          };
        }),
      )
      .handle("credits", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return yield* links.credits(params.tenantId).pipe(Effect.catch(storeDown));
        }),
      )
      .handle("redeemInviteLink", ({ params }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { role, tenant } = yield* tenantFor(store, user, params.tenantId);
          yield* requireTenantAdmin(role, "redeem an invite link");
          const link = yield* inviteOfRequest;
          if (!link)
            return yield* new NotFound({
              message: "no invite link to redeem: open the link again",
            });
          const result = yield* redeemInviteLink(tenant.id, link.id, user.userId).pipe(
            Effect.provideService(InviteLinks, links),
            Effect.provideService(Store, store),
            Effect.provideService(WebEnv, env),
            Effect.catch(storeDown),
          );
          if (result._tag === "AlreadyRedeemed")
            return yield* new Invalid({
              message: `${tenant.login} already redeemed an invite link`,
            });
          if (result._tag === "Revoked")
            return yield* new Forbidden({ message: `${tenant.login}'s access is revoked` });
          if (result._tag === "Unavailable")
            return yield* new NotFound({
              message: "this invite link expired, was used up or was disabled",
            });
          const updated = yield* store.tenant(tenant.id).pipe(Effect.catch(storeDown));
          return {
            code: result.code,
            creditCents: result.creditCents,
            tenant: tenantView(Option.getOrElse(updated, () => tenant)),
          };
        }),
      )
      .handle("me", () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const tenants = yield* store.tenantsOf(user.userId).pipe(Effect.catch(storeDown));
          const invite = yield* inviteOfRequest;
          return {
            invite: invite ? { code: invite.code, creditCents: invite.credit_cents } : null,
            user: {
              id: user.userId,
              login: user.login,
              avatarUrl: `https://avatars.githubusercontent.com/u/${user.userId}?v=4`,
            },
            isAdmin: user.isAdmin,
            tenants,
            installUrl: env.GITHUB_APP_SLUG
              ? `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`
              : null,
            cacheUrl: env.CACHE_URL,
            actionRef: actionRef(env),
          };
        }),
      )
      .handle("tenant", ({ params }) =>
        Effect.gen(function* () {
          const { tenant } = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return tenantView(tenant);
        }),
      )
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
          const expiresAt =
            payload.expiresInDays === null ? null : Date.now() + payload.expiresInDays * 86_400_000;
          return yield* store
            .createToken(params.tenantId, user.userId, {
              name: payload.name,
              canWrite: payload.canWrite,
              expiresAt,
            })
            .pipe(Effect.catch(storeDown));
        }),
      )
      .handle("revokeToken", ({ params }) =>
        Effect.gen(function* () {
          const { role } = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          yield* requireTenantAdmin(role, "revoke tokens");
          const done = yield* store
            .revokeToken(params.tenantId, params.tokenId)
            .pipe(Effect.catch(storeDown));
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
          if (bad)
            return yield* new Invalid({
              message: `bad rule ${bad.repository} ${bad.ref}: use owner/repo globs and refs/… or @default`,
            });
          yield* store.setRules(params.tenantId, payload.rules).pipe(Effect.catch(storeDown));
          if (user.isAdmin) {
            yield* store
              .audit({
                adminId: user.userId,
                action: "set-rules",
                tenantId: params.tenantId,
                detail: payload,
              })
              .pipe(Effect.catch(storeDown));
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
          const rows = yield* reports
            .recent(params.tenantId, query.repository, INSIGHT_JOBS)
            .pipe(Effect.catch(storeDown));
          return Findings.insightsOf(query.repository, rows);
        }),
      )
      .handle("githubRepositories", ({ params }) =>
        Effect.gen(function* () {
          const { tenant, role } = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          return yield* githubRepositories(tenant, role).pipe(
            Effect.provideService(GitHubApp, app),
          );
        }),
      )
      .handle("workflows", ({ params, query }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { tenant, role } = yield* tenantFor(store, user, params.tenantId);
          return yield* repositoryWorkflows(tenant, { user, role }, query.repository).pipe(
            Effect.provideService(GitHubApp, app),
          );
        }),
      )
      .handle("openSetupPullRequest", ({ params, payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { tenant, role } = yield* tenantFor(store, user, params.tenantId);
          return yield* openSetupPullRequest(
            tenant,
            { user, role },
            payload.repository,
            actionRef(env),
          ).pipe(Effect.provideService(GitHubApp, app));
        }),
      )
      .handle("cacheFill", ({ params, query }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { tenant, role } = yield* tenantFor(store, user, params.tenantId);
          return yield* cacheFill(tenant, { user, role }, query.repository).pipe(
            Effect.provideService(GitHubApp, app),
            Effect.provideService(CiReports, reports),
          );
        }),
      )
      .handle("fillCache", ({ params, payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const { tenant, role } = yield* tenantFor(store, user, params.tenantId);
          return yield* fillCache(tenant, { user, role }, payload.repository).pipe(
            Effect.provideService(GitHubApp, app),
            Effect.provideService(CiReports, reports),
          );
        }),
      )
      .handle("crash", ({ params }) =>
        Effect.gen(function* () {
          yield* tenantFor(store, yield* CurrentUser, params.tenantId);
          const row = yield* reports
            .get(params.tenantId, params.reportId)
            .pipe(Effect.catch(storeDown));
          const crash = row?.report.crashes?.[params.index];
          if (!row || !crash)
            return yield* new NotFound({
              message: `no crash ${params.index} in report ${params.reportId}`,
            });
          return {
            repository: row.repository,
            reportId: row.id,
            index: params.index,
            job: row.report.job,
            crash,
          };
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
    const env = yield* WebEnv;
    const links = yield* InviteLinks;
    const view = (l: Parameters<typeof linkView>[0]) => linkView(l, env.PUBLIC_URL);
    const sql = yield* SqlClient.SqlClient;
    const growthSource = yield* GrowthSource;
    const teamRequests = yield* TeamRequests;
    return handlers
      .handle("growth", ({ query }) =>
        Effect.gen(function* () {
          yield* requireAdmin;
          const all = yield* links.list.pipe(Effect.catch(storeDown));
          return yield* growth(Number(query.days ?? "30"), all).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(GrowthSource, growthSource),
            Effect.catch(storeDown),
          );
        }),
      )
      .handle("settings", () =>
        requireAdmin.pipe(
          Effect.andThen(store.autoApprove.pipe(Effect.catch(storeDown))),
          Effect.map((autoApprove) => ({ autoApprove })),
        ),
      )
      .handle("setSettings", ({ payload }) =>
        Effect.gen(function* () {
          const admin = yield* requireAdmin;
          yield* store
            .setAutoApprove(payload.autoApprove, admin.userId)
            .pipe(Effect.catch(storeDown));
          yield* store
            .audit({ adminId: admin.userId, action: "settings", tenantId: null, detail: payload })
            .pipe(Effect.catch(storeDown));
          return { autoApprove: payload.autoApprove };
        }),
      )
      .handle("inviteLinks", () =>
        requireAdmin.pipe(
          Effect.andThen(links.list.pipe(Effect.catch(storeDown))),
          Effect.map((rows) => rows.map(view)),
        ),
      )
      .handle("createInviteLink", ({ payload }) =>
        Effect.gen(function* () {
          const admin = yield* requireAdmin;
          const code = normalizeCode(payload.code);
          if (code && !CODE.test(code))
            return yield* new Invalid({
              message: "a code is 3–40 letters, digits and dashes, starting with a letter or digit",
            });
          const created = yield* links
            .create(admin.userId, {
              code,
              label: payload.label.trim(),
              creditCents: payload.creditCents,
              maxRedemptions: payload.maxRedemptions,
              expiresAt:
                payload.expiresInDays === null
                  ? null
                  : Date.now() + payload.expiresInDays * 86_400_000,
            })
            .pipe(Effect.catch(storeDown));
          if (Option.isNone(created))
            return yield* new Invalid({ message: `the code ${code} is taken` });
          yield* store
            .audit({
              adminId: admin.userId,
              action: "invite-link:create",
              tenantId: null,
              detail: {
                code: created.value.code,
                creditCents: payload.creditCents,
                maxRedemptions: payload.maxRedemptions,
              },
            })
            .pipe(Effect.catch(storeDown));
          return view(created.value);
        }),
      )
      .handle("setInviteLinkActive", ({ params, payload }) =>
        Effect.gen(function* () {
          const admin = yield* requireAdmin;
          const link = yield* links
            .setActive(params.linkId, payload.active)
            .pipe(Effect.catch(storeDown));
          if (Option.isNone(link)) return yield* new NotFound({ message: "no such invite link" });
          yield* store
            .audit({
              adminId: admin.userId,
              action: payload.active ? "invite-link:enable" : "invite-link:disable",
              tenantId: null,
              detail: { code: link.value.code },
            })
            .pipe(Effect.catch(storeDown));
          return view(link.value);
        }),
      )
      .handle("inviteLinkRedemptions", ({ params }) =>
        Effect.gen(function* () {
          yield* requireAdmin;
          const link = yield* links.get(params.linkId).pipe(Effect.catch(storeDown));
          if (Option.isNone(link)) return yield* new NotFound({ message: "no such invite link" });
          const rows = yield* links.redemptions(params.linkId).pipe(Effect.catch(storeDown));
          return rows.map((r) => ({
            tenantId: r.tenant_id,
            login: r.login,
            status: r.status,
            userId: r.user_id,
            userLogin: r.user_login,
            creditCents: r.credit_cents,
            createdAt: r.created_at,
          }));
        }),
      )
      .handle("tenants", () =>
        requireAdmin.pipe(Effect.andThen(store.allTenants.pipe(Effect.catch(storeDown)))),
      )
      .handle("setStatus", ({ params, payload }) =>
        Effect.gen(function* () {
          const admin = yield* requireAdmin;
          const tenant = yield* store
            .setStatus(params.tenantId, payload.status)
            .pipe(Effect.catch(storeDown));
          if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
          yield* store
            .audit({
              adminId: admin.userId,
              action: `status:${payload.status}`,
              tenantId: params.tenantId,
              detail: { login: tenant.value.login },
            })
            .pipe(Effect.catch(storeDown));
          if (payload.status === "approved")
            yield* Effect.promise(() =>
              markMilestone(env.DB, env.EVENTS, params.tenantId, "approved", "admin").catch(
                () => false,
              ),
            );
          return tenantView(tenant.value);
        }),
      )
      .handle("setQuotas", ({ params, payload }) =>
        Effect.gen(function* () {
          const admin = yield* requireAdmin;
          const values = [payload.storageBytes, payload.egressBytes, payload.ops];
          if (values.some((v) => !Number.isFinite(v) || v < 0 || v > 1e6 * GiB))
            return yield* new Invalid({ message: "quotas must be between 0 and 1 PiB" });
          const tenant = yield* store
            .setQuotas(params.tenantId, payload)
            .pipe(Effect.catch(storeDown));
          if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
          yield* store
            .audit({
              adminId: admin.userId,
              action: "set-quotas",
              tenantId: params.tenantId,
              detail: payload,
            })
            .pipe(Effect.catch(storeDown));
          return tenantView(tenant.value);
        }),
      )
      .handle("teamRequests", () =>
        requireAdmin.pipe(
          Effect.andThen(teamRequests.latest(ADMIN_TEAM_REQUESTS).pipe(Effect.catch(storeDown))),
          Effect.map((rows) => rows.map(teamRequestView)),
        ),
      )
      .handle("audit", () =>
        requireAdmin.pipe(
          Effect.andThen(store.auditLog(200).pipe(Effect.catch(storeDown))),
          Effect.map((rows) =>
            rows.map((r) => ({
              id: r.id,
              at: r.at,
              adminId: r.admin_id,
              adminLogin: r.admin_login,
              action: r.action,
              tenantId: r.tenant_id,
              detail: r.detail,
            })),
          ),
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
    const app = yield* GitHubApp;
    const team = yield* TeamStore;
    return handlers
      .handle("config", () =>
        Effect.succeed({
          githubClientId: env.GITHUB_CLIENT_ID || null,
          cacheUrl: env.CACHE_URL,
          actionRef: actionRef(env),
        }),
      )
      .handle("login", ({ payload }) =>
        Effect.gen(function* () {
          // Only a token GitHub issued to this App: another app's token lists that app's
          // installations, and would sign its holder in to accounts that never installed Warmbuild.
          const own = yield* github
            .ownsToken(payload.githubToken)
            .pipe(Effect.mapError(() => new SignedOut()));
          if (!own) return yield* new SignedOut();
          const user = yield* github
            .user(payload.githubToken)
            .pipe(Effect.mapError(() => new SignedOut()));
          const memberships = yield* membershipsOf(payload.githubToken).pipe(
            Effect.provideService(GitHub, github),
            Effect.mapError(() => new SignedOut()),
          );
          const signedIn = yield* store.signIn(user, memberships).pipe(Effect.catch(storeDown));
          recordEvent(env.EVENTS, {
            name: "cli_login",
            detail: signedIn.newUser ? "new" : "returning",
          });
          if (payload.repositories && payload.repositories.length > 0) {
            yield* checkRepositories(user, payload.repositories).pipe(
              Effect.provideService(TeamStore, team),
              Effect.provideService(GitHubApp, app),
              Effect.catch(storeDown),
            );
          }
          const access = yield* team.accessOf(user.id).pipe(Effect.catch(storeDown));

          // Members reach the whole account; anyone else the repositories GitHub or an invite grants,
          // on approved accounts only. An admin's revoke on the team page wins over both.
          interface Candidate {
            readonly id: string;
            readonly login: string;
            readonly role?: "admin" | "member";
            readonly repositories: Array<string>;
            until: number | null;
          }
          const candidates = new Map<string, Candidate>();
          for (const m of memberships) {
            const account = m.installation.account;
            if (
              m.role !== "admin" &&
              (yield* team.isBlocked(account.id, user.id).pipe(Effect.catch(storeDown)))
            )
              continue;
            candidates.set(account.id, {
              id: account.id,
              login: account.login,
              role: m.role,
              repositories: [],
              until: null,
            });
          }
          for (const a of access) {
            if (a.status !== "approved" || candidates.get(a.tenantId)?.role) continue;
            const c = candidates.get(a.tenantId) ?? {
              id: a.tenantId,
              login: a.tenant,
              repositories: [],
              until: 0,
            };
            c.repositories.push(a.repository);
            c.until =
              c.until === null || a.expiresAt === null ? null : Math.max(c.until, a.expiresAt);
            candidates.set(a.tenantId, c);
          }
          const all = [...candidates.values()];
          const chosen = payload.tenant
            ? all.find((t) => t.login.toLowerCase() === payload.tenant!.toLowerCase())
            : all.length === 1
              ? all[0]
              : undefined;
          if (!chosen) {
            if (all.length === 0) {
              const repos = payload.repositories?.length
                ? ` GitHub does not list you as a collaborator on ${payload.repositories.join(", ")} of an approved account with the App installed.`
                : "";
              return yield* new Forbidden({
                message: `no Warmbuild account for you yet.${repos} Ask an admin of the account for an invite link, or install the Warmbuild GitHub App on your own account.`,
              });
            }
            if (payload.tenant)
              return yield* new Forbidden({
                message: `no access to ${payload.tenant}; you can use: ${all.map((t) => t.login).join(", ")}`,
              });
            return yield* new ChooseTenant({ tenants: all.map((t) => t.login) });
          }
          if (payload.write)
            yield* requireTenantAdmin(
              chosen.role === "admin" ? "admin" : "member",
              "create write tokens",
            );
          const maxAt = Date.now() + CLI_TOKEN_DAYS * 86_400_000;
          const scoped = chosen.role === undefined;
          const expiresAt = scoped && chosen.until !== null ? Math.min(maxAt, chosen.until) : maxAt;
          const created = yield* store
            .createToken(chosen.id, user.id, {
              name:
                payload.name ??
                `warmbuild login (${user.login})${payload.write ? ", write" : ""}${scoped ? `, ${chosen.repositories.join(" ")}` : ""}`.slice(
                  0,
                  200,
                ),
              canWrite: payload.write === true && !scoped,
              expiresAt,
              scope: scoped ? "repositories" : "account",
            })
            .pipe(Effect.catch(storeDown));
          return {
            token: created.token,
            tenant: chosen.login,
            expiresAt,
            ...(scoped ? { repositories: chosen.repositories } : {}),
          };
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
          // GitHub also lists an installation to collaborators on one of its repositories; they get
          // repository access (checkRepositories), not the whole account.
          if (installation.account.type === "User")
            return installation.account.id === user.id
              ? [{ installation, role: "admin" as const }]
              : [];
          const role = yield* github.orgRole(token, installation.account.login);
          return role ? [{ installation, role }] : [];
        }),
      { concurrency: 4 },
    ).pipe(Effect.map((rows) => rows.flat()));
  });

// The team page: members, collaborators and invited developers, with what their Macs' builds got
// from the cache (by API token) over the last 30 days.
export const teamView = (
  rows: TeamRows,
  subjects: ReadonlyArray<SubjectStats>,
): Array<Developer> => {
  const out = new Map<
    string,
    { -readonly [K in keyof Developer]: Developer[K] } & { repositories: Array<string> }
  >();
  const entry = (userId: string, login: string, avatarUrl: string | null) => {
    let d = out.get(userId);
    if (!d) {
      d = {
        userId,
        login,
        avatarUrl,
        access: "former",
        repositories: [],
        accessUntil: null,
        tokens: 0,
        lastUsedAt: null,
        builds: 0,
        lastBuildAt: null,
        hits: 0,
        misses: 0,
        revoked: false,
      };
      out.set(userId, d);
    }
    return d;
  };
  for (const m of rows.members) entry(m.userId, m.login, m.avatarUrl).access = m.role;
  for (const a of rows.access) {
    const d = entry(a.userId, a.login, a.avatarUrl);
    if (d.access !== "admin" && d.access !== "member" && d.access !== "github") {
      d.access = a.source;
      d.accessUntil = a.expiresAt;
    } else if (d.access === "github" && a.source === "github") d.accessUntil = null;
    if (a.source === "invite" && d.access === "invite")
      d.accessUntil = Math.max(d.accessUntil ?? 0, a.expiresAt ?? 0);
    if (!d.repositories.includes(a.repository)) d.repositories.push(a.repository);
  }
  const bySubject = new Map(subjects.map((s) => [s.subject, s]));
  for (const t of rows.tokens) {
    const d = entry(t.userId, t.login, t.avatarUrl);
    if (t.live) d.tokens++;
    if (t.lastUsedAt !== null) d.lastUsedAt = Math.max(d.lastUsedAt ?? 0, t.lastUsedAt);
    const s = bySubject.get(`token:${t.id}`);
    if (s) {
      d.builds += s.builds;
      d.hits += s.hits;
      d.misses += s.misses;
      d.lastBuildAt = Math.max(d.lastBuildAt ?? 0, s.lastAt);
    }
  }
  for (const b of rows.blocked) entry(b.userId, b.login, b.avatarUrl).revoked = true;
  return [...out.values()].sort(
    (a, b) => (b.lastBuildAt ?? 0) - (a.lastBuildAt ?? 0) || a.login.localeCompare(b.login),
  );
};

export const ApiLive = HttpApiBuilder.layer(WebApi).pipe(
  Layer.provide([AccountLive, AdminLive, CliLive]),
  Layer.provide(UserAuthLive),
);
