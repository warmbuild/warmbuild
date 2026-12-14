import type { Invite } from "@warmbuild/api";
import { randomToken, sha256Hex } from "@warmbuild/backend/crypto";
import { Effect, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { revokeIdleTokens } from "./repo-access-sql.ts";
import type { StoreWrap } from "../store/store.ts";
import type { TeamStore } from "./team-store.ts";

type InviteQueries = Pick<
  TeamStore["Service"],
  "invites" | "createInvite" | "revokeInvite" | "redeem"
>;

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

const inviteView = (row: typeof InviteRow.Type): Invite => ({
  id: row.id,
  repository: row.repository,
  note: row.note,
  createdBy: row.created_by,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  uses: row.uses,
  revoked: row.revoked_at !== null,
});

interface LiveInvite {
  readonly id: string;
  readonly tenant_id: string;
  readonly repository: string;
  readonly expires_at: number;
  readonly login: string;
}

interface CreateInviteOptions {
  readonly repository: string;
  readonly note: string;
  readonly expiresAt: number;
}

const liveInviteByHash = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  hash: string,
  now: number,
) {
  const rows = yield* sql<LiveInvite>`
    SELECT i.id, i.tenant_id, i.repository, i.expires_at, t.login
    FROM invites i JOIN tenants t ON t.id = i.tenant_id
    WHERE i.hash = ${hash} AND i.revoked_at IS NULL AND i.expires_at > ${now}`;
  return rows[0];
});

const isBlockedFrom = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
) {
  const rows = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM access_blocks
    WHERE tenant_id = ${tenantId} AND user_id = ${userId}`;
  return (rows[0]?.n ?? 0) > 0;
});

const liveInviteAccessOf = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  invite: LiveInvite,
  userId: string,
  now: number,
) {
  const rows = yield* sql<{ invite_id: string | null }>`SELECT invite_id FROM repo_access
    WHERE tenant_id = ${invite.tenant_id} AND user_id = ${userId}
      AND repository = ${invite.repository} AND source = 'invite' AND revoked_at IS NULL
      AND expires_at > ${now}`;
  return rows[0];
});

const upsertInviteAccess = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  invite: LiveInvite,
  userId: string,
  now: number,
) {
  yield* sql`INSERT INTO repo_access
      (tenant_id, user_id, repository, source, invite_id, created_at, checked_at, expires_at)
    VALUES (${invite.tenant_id}, ${userId}, ${invite.repository}, 'invite', ${invite.id},
      ${now}, ${now}, ${invite.expires_at})
    ON CONFLICT (tenant_id, user_id, repository, source) DO UPDATE SET
      invite_id = excluded.invite_id, checked_at = excluded.checked_at,
      expires_at = excluded.expires_at, revoked_at = NULL`;
});

const grantInviteAccess = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  invite: LiveInvite,
  userId: string,
  now: number,
) {
  const existing = yield* liveInviteAccessOf(sql, invite, userId, now);
  yield* upsertInviteAccess(sql, invite, userId, now);
  if (existing?.invite_id !== invite.id)
    yield* sql`UPDATE invites SET uses = uses + 1 WHERE id = ${invite.id}`;
});

const redeemCode = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  code: string,
  userId: string,
) {
  const now = Date.now();
  const hash = yield* Effect.promise(() => sha256Hex(code));
  const invite = yield* liveInviteByHash(sql, hash, now);
  if (!invite) return Option.none();
  const blocked = yield* isBlockedFrom(sql, invite.tenant_id, userId);
  const result = {
    tenantId: invite.tenant_id,
    tenant: invite.login,
    repository: invite.repository,
    expiresAt: invite.expires_at,
    blocked,
  };
  if (blocked) return Option.some(result);
  yield* grantInviteAccess(sql, invite, userId, now);
  return Option.some(result);
});

const findInvites = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.String,
    Result: InviteRow,
    execute: (id) => sql`SELECT i.id, i.tenant_id, i.repository, i.note,
        COALESCE(u.login, i.created_by) AS created_by, i.created_at, i.expires_at, i.revoked_at,
        i.uses
      FROM invites i LEFT JOIN users u ON u.id = i.created_by
      WHERE i.tenant_id = ${id} ORDER BY i.created_at DESC LIMIT 200`,
  });

const createInvite = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
  options: CreateInviteOptions,
) {
  const code = randomToken("wbi_");
  const id = randomToken("inv_", 9);
  const now = Date.now();
  const hash = yield* Effect.promise(() => sha256Hex(code));
  yield* sql`INSERT INTO invites
      (id, tenant_id, repository, note, hash, created_by, created_at, expires_at)
    VALUES (${id}, ${tenantId}, ${options.repository}, ${options.note}, ${hash}, ${userId},
      ${now}, ${options.expiresAt})`;
  const users = yield* sql<{ login: string }>`SELECT login FROM users WHERE id = ${userId}`;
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
});

const revokeInvite = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  inviteId: string,
) {
  const now = Date.now();
  const revoked = yield* sql<{ id: string }>`UPDATE invites SET revoked_at = ${now}
    WHERE id = ${inviteId} AND tenant_id = ${tenantId} AND revoked_at IS NULL RETURNING id`;
  if (revoked.length === 0) return false;
  const grants = yield* sql<{ user_id: string }>`UPDATE repo_access SET revoked_at = ${now}
    WHERE tenant_id = ${tenantId} AND invite_id = ${inviteId} AND revoked_at IS NULL
    RETURNING user_id`;
  const userIds = new Set(grants.map((grant) => grant.user_id));
  for (const userId of userIds) yield* revokeIdleTokens(sql, tenantId, userId);
  return true;
});

export const teamInviteQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): InviteQueries => {
  const invitesOf = findInvites(sql);
  return {
    invites: (tenantId) => wrap(Effect.map(invitesOf(tenantId), (rows) => rows.map(inviteView))),
    createInvite: (tenantId, userId, options) => wrap(createInvite(sql, tenantId, userId, options)),
    revokeInvite: (tenantId, inviteId) => wrap(revokeInvite(sql, tenantId, inviteId)),
    redeem: (code, userId) => wrap(redeemCode(sql, code, userId)),
  };
};
