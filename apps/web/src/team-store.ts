import type { Invite } from "@warmbuild/api";
import { randomToken, sha256Hex } from "@warmbuild/backend/crypto";
import { TenantRow } from "@warmbuild/backend/tenants";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { StoreError } from "./store.ts";

// Team access (migrations/0005_team_access.sql): developers who read an account's cache through
// GitHub access to one of its repositories or an invite link, and the admins' view of them.

export interface LiveAccess {
  readonly tenantId: string;
  readonly tenant: string;
  readonly status: "pending" | "approved" | "revoked";
  readonly repository: string;
  readonly source: "github" | "invite";
  readonly expiresAt: number | null;
}

export interface TeamRows {
  readonly members: ReadonlyArray<{
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
    readonly role: "admin" | "member";
  }>;
  readonly access: ReadonlyArray<{
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
    readonly repository: string;
    readonly source: "github" | "invite";
    readonly expiresAt: number | null;
  }>;
  readonly tokens: ReadonlyArray<{
    readonly id: string;
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
    readonly lastUsedAt: number | null;
    readonly live: boolean;
  }>;
  readonly blocked: ReadonlyArray<{
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
  }>;
}

export interface StaleAccess {
  readonly tenantId: string;
  readonly userId: string;
  readonly repository: string;
  readonly installationId: string | null;
}

const InviteRow = Schema.Struct({
  id: Schema.String,
  tenant_id: Schema.String,
  repository: Schema.String,
  note: Schema.String,
  created_by: Schema.String,
  created_at: Schema.Number,
  expires_at: Schema.Number,
  revoked_at: Schema.NullOr(Schema.Number),
  uses: Schema.Number,
});

const inviteView = (r: typeof InviteRow.Type): Invite => ({
  id: r.id,
  repository: r.repository,
  note: r.note,
  createdBy: r.created_by,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  uses: r.uses,
  revoked: r.revoked_at !== null,
});

export class TeamStore extends Context.Service<
  TeamStore,
  {
    readonly tenantByLogin: (login: string) => Effect.Effect<Option.Option<TenantRow>, StoreError>;
    readonly grantGithub: (
      tenantId: string,
      userId: string,
      repository: string,
    ) => Effect.Effect<void, StoreError>;
    readonly dropGithub: (
      tenantId: string,
      userId: string,
      repository: string,
    ) => Effect.Effect<void, StoreError>;
    readonly touchChecked: (
      tenantId: string,
      userId: string,
      repository: string,
    ) => Effect.Effect<void, StoreError>;
    // Live repository access of a user on every account, without accounts that revoked them.
    readonly accessOf: (userId: string) => Effect.Effect<ReadonlyArray<LiveAccess>, StoreError>;
    readonly isBlocked: (tenantId: string, userId: string) => Effect.Effect<boolean, StoreError>;
    readonly team: (tenantId: string) => Effect.Effect<TeamRows, StoreError>;
    // Revokes the user's tokens on the account and keeps them out until `unblock`.
    readonly block: (
      tenantId: string,
      userId: string,
      by: string,
    ) => Effect.Effect<boolean, StoreError>;
    readonly unblock: (tenantId: string, userId: string) => Effect.Effect<boolean, StoreError>;
    readonly invites: (tenantId: string) => Effect.Effect<ReadonlyArray<Invite>, StoreError>;
    readonly createInvite: (
      tenantId: string,
      userId: string,
      options: { readonly repository: string; readonly note: string; readonly expiresAt: number },
    ) => Effect.Effect<{ readonly code: string; readonly invite: Invite }, StoreError>;
    // Also ends the access granted through it.
    readonly revokeInvite: (
      tenantId: string,
      inviteId: string,
    ) => Effect.Effect<boolean, StoreError>;
    readonly redeem: (
      code: string,
      userId: string,
    ) => Effect.Effect<
      Option.Option<{
        readonly tenantId: string;
        readonly tenant: string;
        readonly repository: string;
        readonly expiresAt: number;
        readonly blocked: boolean;
      }>,
      StoreError
    >;
    // GitHub-granted access not confirmed since `before`, oldest first.
    readonly staleGithub: (
      before: number,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<StaleAccess>, StoreError>;
    // Read-only repository tokens of a user who has no live access left on the account.
    readonly revokeIdleTokens: (
      tenantId: string,
      userId: string,
    ) => Effect.Effect<number, StoreError>;
  }
>()("warmbuild/TeamStore") {
  static readonly layer = Layer.effect(
    TeamStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const wrap = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.mapError((cause) => new StoreError({ cause })));
      const findTenantByLogin = SqlSchema.findOneOption({
        Request: Schema.String,
        Result: TenantRow,
        execute: (login) =>
          sql`SELECT * FROM tenants WHERE lower(login) = ${login.toLowerCase()} AND installation_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1`,
      });
      const findInvites = SqlSchema.findAll({
        Request: Schema.String,
        Result: InviteRow,
        execute: (
          id,
        ) => sql`SELECT i.id, i.tenant_id, i.repository, i.note, COALESCE(u.login, i.created_by) AS created_by, i.created_at, i.expires_at, i.revoked_at, i.uses
          FROM invites i LEFT JOIN users u ON u.id = i.created_by WHERE i.tenant_id = ${id} ORDER BY i.created_at DESC LIMIT 200`,
      });
      const liveRows = (now: number) =>
        sql`a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > ${now})`;

      const revokeIdleTokens = (tenantId: string, userId: string) =>
        Effect.gen(function* () {
          const now = Date.now();
          const live = yield* sql<{
            n: number;
          }>`SELECT COUNT(*) AS n FROM repo_access a WHERE a.tenant_id = ${tenantId} AND a.user_id = ${userId} AND ${liveRows(now)}`;
          if ((live[0]?.n ?? 0) > 0) return 0;
          const rows = yield* sql<{ id: string }>`UPDATE api_tokens SET revoked_at = ${now}
            WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND scope = 'repositories' AND revoked_at IS NULL RETURNING id`;
          return rows.length;
        });

      return {
        tenantByLogin: (login) => wrap(findTenantByLogin(login)),
        grantGithub: (tenantId, userId, repository) =>
          wrap(
            Effect.gen(function* () {
              const now = Date.now();
              yield* sql`INSERT INTO repo_access (tenant_id, user_id, repository, source, created_at, checked_at)
                VALUES (${tenantId}, ${userId}, ${repository.toLowerCase()}, 'github', ${now}, ${now})
                ON CONFLICT (tenant_id, user_id, repository, source) DO UPDATE SET checked_at = excluded.checked_at, revoked_at = NULL`;
            }),
          ),
        dropGithub: (tenantId, userId, repository) =>
          wrap(
            Effect.gen(function* () {
              const now = Date.now();
              yield* sql`UPDATE repo_access SET revoked_at = ${now}, checked_at = ${now}
                WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND repository = ${repository.toLowerCase()} AND source = 'github' AND revoked_at IS NULL`;
              yield* revokeIdleTokens(tenantId, userId);
            }),
          ),
        touchChecked: (tenantId, userId, repository) =>
          wrap(
            sql`UPDATE repo_access SET checked_at = ${Date.now()}
              WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND repository = ${repository} AND source = 'github'`.pipe(
              Effect.asVoid,
            ),
          ),
        accessOf: (userId) =>
          wrap(
            sql<{
              tenant_id: string;
              login: string;
              status: "pending" | "approved" | "revoked";
              repository: string;
              source: "github" | "invite";
              expires_at: number | null;
            }>`
              SELECT a.tenant_id, t.login, t.status, a.repository, a.source, a.expires_at FROM repo_access a JOIN tenants t ON t.id = a.tenant_id
              WHERE a.user_id = ${userId} AND ${liveRows(Date.now())}
                AND NOT EXISTS (SELECT 1 FROM access_blocks b WHERE b.tenant_id = a.tenant_id AND b.user_id = a.user_id)
              ORDER BY a.tenant_id, a.repository`.pipe(
              Effect.map((rows) =>
                rows.map((r) => ({
                  tenantId: r.tenant_id,
                  tenant: r.login,
                  status: r.status,
                  repository: r.repository,
                  source: r.source,
                  expiresAt: r.expires_at,
                })),
              ),
            ),
          ),
        isBlocked: (tenantId, userId) =>
          wrap(
            sql<{
              n: number;
            }>`SELECT COUNT(*) AS n FROM access_blocks WHERE tenant_id = ${tenantId} AND user_id = ${userId}`.pipe(
              Effect.map((r) => (r[0]?.n ?? 0) > 0),
            ),
          ),
        team: (tenantId) =>
          wrap(
            Effect.gen(function* () {
              const now = Date.now();
              const members = yield* sql<{
                user_id: string;
                login: string;
                avatar_url: string | null;
                role: "admin" | "member";
              }>`
                SELECT m.user_id, u.login, u.avatar_url, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ${tenantId}`;
              const access = yield* sql<{
                user_id: string;
                login: string;
                avatar_url: string | null;
                repository: string;
                source: "github" | "invite";
                expires_at: number | null;
              }>`
                SELECT a.user_id, u.login, u.avatar_url, a.repository, a.source, a.expires_at FROM repo_access a JOIN users u ON u.id = a.user_id
                WHERE a.tenant_id = ${tenantId} AND ${liveRows(now)} ORDER BY a.repository`;
              const tokens = yield* sql<{
                id: string;
                user_id: string;
                login: string;
                avatar_url: string | null;
                last_used_at: number | null;
                live: number;
              }>`
                SELECT k.id, k.user_id, u.login, u.avatar_url, k.last_used_at,
                  CASE WHEN k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ${now}) THEN 1 ELSE 0 END AS live
                FROM api_tokens k JOIN users u ON u.id = k.user_id
                WHERE k.tenant_id = ${tenantId} AND (k.revoked_at IS NULL OR k.last_used_at > ${now - 90 * 86_400_000})`;
              const blocked = yield* sql<{
                user_id: string;
                login: string;
                avatar_url: string | null;
              }>`
                SELECT b.user_id, u.login, u.avatar_url FROM access_blocks b JOIN users u ON u.id = b.user_id WHERE b.tenant_id = ${tenantId}`;
              return {
                members: members.map((m) => ({
                  userId: m.user_id,
                  login: m.login,
                  avatarUrl: m.avatar_url,
                  role: m.role,
                })),
                access: access.map((a) => ({
                  userId: a.user_id,
                  login: a.login,
                  avatarUrl: a.avatar_url,
                  repository: a.repository,
                  source: a.source,
                  expiresAt: a.expires_at,
                })),
                tokens: tokens.map((t) => ({
                  id: t.id,
                  userId: t.user_id,
                  login: t.login,
                  avatarUrl: t.avatar_url,
                  lastUsedAt: t.last_used_at,
                  live: t.live === 1,
                })),
                blocked: blocked.map((b) => ({
                  userId: b.user_id,
                  login: b.login,
                  avatarUrl: b.avatar_url,
                })),
              };
            }),
          ),
        block: (tenantId, userId, by) =>
          wrap(
            Effect.gen(function* () {
              const known = yield* sql<{
                n: number;
              }>`SELECT COUNT(*) AS n FROM users WHERE id = ${userId}`;
              if ((known[0]?.n ?? 0) === 0) return false;
              const now = Date.now();
              yield* sql`INSERT INTO access_blocks (tenant_id, user_id, blocked_by, blocked_at) VALUES (${tenantId}, ${userId}, ${by}, ${now})
                ON CONFLICT (tenant_id, user_id) DO NOTHING`;
              yield* sql`UPDATE api_tokens SET revoked_at = ${now} WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND revoked_at IS NULL`;
              return true;
            }),
          ),
        unblock: (tenantId, userId) =>
          wrap(
            sql<{
              user_id: string;
            }>`DELETE FROM access_blocks WHERE tenant_id = ${tenantId} AND user_id = ${userId} RETURNING user_id`.pipe(
              Effect.map((r) => r.length > 0),
            ),
          ),
        invites: (tenantId) =>
          wrap(findInvites(tenantId).pipe(Effect.map((rows) => rows.map(inviteView)))),
        createInvite: (tenantId, userId, options) =>
          wrap(
            Effect.gen(function* () {
              const code = randomToken("wbi_");
              const id = randomToken("inv_", 9);
              const now = Date.now();
              const hash = yield* Effect.promise(() => sha256Hex(code));
              yield* sql`INSERT INTO invites (id, tenant_id, repository, note, hash, created_by, created_at, expires_at)
                VALUES (${id}, ${tenantId}, ${options.repository}, ${options.note}, ${hash}, ${userId}, ${now}, ${options.expiresAt})`;
              const users = yield* sql<{
                login: string;
              }>`SELECT login FROM users WHERE id = ${userId}`;
              return {
                code,
                invite: {
                  id,
                  repository: options.repository,
                  note: options.note,
                  createdBy: users[0]?.login ?? userId,
                  createdAt: now,
                  expiresAt: options.expiresAt,
                  uses: 0,
                  revoked: false,
                },
              };
            }),
          ),
        revokeInvite: (tenantId, inviteId) =>
          wrap(
            Effect.gen(function* () {
              const now = Date.now();
              const rows = yield* sql<{
                id: string;
              }>`UPDATE invites SET revoked_at = ${now} WHERE id = ${inviteId} AND tenant_id = ${tenantId} AND revoked_at IS NULL RETURNING id`;
              if (rows.length === 0) return false;
              const users = yield* sql<{
                user_id: string;
              }>`UPDATE repo_access SET revoked_at = ${now}
                WHERE tenant_id = ${tenantId} AND invite_id = ${inviteId} AND revoked_at IS NULL RETURNING user_id`;
              for (const u of new Set(users.map((r) => r.user_id)))
                yield* revokeIdleTokens(tenantId, u);
              return true;
            }),
          ),
        redeem: (code, userId) =>
          wrap(
            Effect.gen(function* () {
              const now = Date.now();
              const hash = yield* Effect.promise(() => sha256Hex(code));
              const rows = yield* sql<{
                id: string;
                tenant_id: string;
                repository: string;
                expires_at: number;
                login: string;
              }>`
                SELECT i.id, i.tenant_id, i.repository, i.expires_at, t.login FROM invites i JOIN tenants t ON t.id = i.tenant_id
                WHERE i.hash = ${hash} AND i.revoked_at IS NULL AND i.expires_at > ${now}`;
              const invite = rows[0];
              if (!invite) return Option.none();
              const blocked = yield* sql<{
                n: number;
              }>`SELECT COUNT(*) AS n FROM access_blocks WHERE tenant_id = ${invite.tenant_id} AND user_id = ${userId}`;
              const result = {
                tenantId: invite.tenant_id,
                tenant: invite.login,
                repository: invite.repository,
                expiresAt: invite.expires_at,
                blocked: (blocked[0]?.n ?? 0) > 0,
              };
              if (result.blocked) return Option.some(result);
              const existing = yield* sql<{
                invite_id: string | null;
              }>`SELECT invite_id FROM repo_access
                WHERE tenant_id = ${invite.tenant_id} AND user_id = ${userId} AND repository = ${invite.repository} AND source = 'invite' AND revoked_at IS NULL AND expires_at > ${now}`;
              yield* sql`INSERT INTO repo_access (tenant_id, user_id, repository, source, invite_id, created_at, checked_at, expires_at)
                VALUES (${invite.tenant_id}, ${userId}, ${invite.repository}, 'invite', ${invite.id}, ${now}, ${now}, ${invite.expires_at})
                ON CONFLICT (tenant_id, user_id, repository, source) DO UPDATE SET invite_id = excluded.invite_id, checked_at = excluded.checked_at,
                  expires_at = excluded.expires_at, revoked_at = NULL`;
              if (existing[0]?.invite_id !== invite.id)
                yield* sql`UPDATE invites SET uses = uses + 1 WHERE id = ${invite.id}`;
              return Option.some(result);
            }),
          ),
        staleGithub: (before, limit) =>
          wrap(
            sql<{
              tenant_id: string;
              user_id: string;
              repository: string;
              installation_id: string | null;
            }>`
              SELECT a.tenant_id, a.user_id, a.repository, t.installation_id FROM repo_access a JOIN tenants t ON t.id = a.tenant_id
              WHERE a.source = 'github' AND a.revoked_at IS NULL AND a.checked_at < ${before} ORDER BY a.checked_at LIMIT ${limit}`.pipe(
              Effect.map((rows) =>
                rows.map((r) => ({
                  tenantId: r.tenant_id,
                  userId: r.user_id,
                  repository: r.repository,
                  installationId: r.installation_id,
                })),
              ),
            ),
          ),
        revokeIdleTokens: (tenantId, userId) => wrap(revokeIdleTokens(tenantId, userId)),
      };
    }),
  );
}
