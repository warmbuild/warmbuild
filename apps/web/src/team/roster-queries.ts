import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { liveRepoAccess } from "./repo-access-sql.ts";
import { DAY_MS } from "../sessions.ts";
import type { StoreWrap } from "../store/store.ts";
import type { TeamStore } from "./team-store.ts";

type RosterQueries = Pick<TeamStore["Service"], "team" | "block" | "unblock">;

const REVOKED_TOKENS_SHOWN_DAYS = 90;

interface MemberRow {
  readonly user_id: string;
  readonly login: string;
  readonly avatar_url: string | null;
  readonly role: "admin" | "member";
}

interface AccessRow {
  readonly user_id: string;
  readonly login: string;
  readonly avatar_url: string | null;
  readonly repository: string;
  readonly source: "github" | "invite";
  readonly expires_at: number | null;
}

interface TokenRow {
  readonly id: string;
  readonly user_id: string;
  readonly login: string;
  readonly avatar_url: string | null;
  readonly last_used_at: number | null;
  readonly live: number;
}

interface BlockedRow {
  readonly user_id: string;
  readonly login: string;
  readonly avatar_url: string | null;
}

const memberView = (member: MemberRow) => ({
  userId: member.user_id,
  login: member.login,
  avatarUrl: member.avatar_url,
  role: member.role,
});

const accessView = (access: AccessRow) => ({
  userId: access.user_id,
  login: access.login,
  avatarUrl: access.avatar_url,
  repository: access.repository,
  source: access.source,
  expiresAt: access.expires_at,
});

const tokenView = (token: TokenRow) => ({
  id: token.id,
  userId: token.user_id,
  login: token.login,
  avatarUrl: token.avatar_url,
  lastUsedAt: token.last_used_at,
  live: token.live === 1,
});

const blockedView = (blocked: BlockedRow) => ({
  userId: blocked.user_id,
  login: blocked.login,
  avatarUrl: blocked.avatar_url,
});

const membersOf = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, tenantId: string) {
  const rows = yield* sql<MemberRow>`
    SELECT m.user_id, u.login, u.avatar_url, m.role
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ${tenantId}`;
  return rows.map(memberView);
});

const accessOf = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  now: number,
) {
  const rows = yield* sql<AccessRow>`
    SELECT a.user_id, u.login, u.avatar_url, a.repository, a.source, a.expires_at
    FROM repo_access a JOIN users u ON u.id = a.user_id
    WHERE a.tenant_id = ${tenantId} AND ${liveRepoAccess(sql, now)} ORDER BY a.repository`;
  return rows.map(accessView);
});

const tokensOf = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  now: number,
) {
  const revokedShownAfter = now - REVOKED_TOKENS_SHOWN_DAYS * DAY_MS;
  const rows = yield* sql<TokenRow>`
    SELECT k.id, k.user_id, u.login, u.avatar_url, k.last_used_at,
      CASE WHEN k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ${now})
        THEN 1 ELSE 0 END AS live
    FROM api_tokens k JOIN users u ON u.id = k.user_id
    WHERE k.tenant_id = ${tenantId}
      AND (k.revoked_at IS NULL OR k.last_used_at > ${revokedShownAfter})`;
  return rows.map(tokenView);
});

const blockedOf = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, tenantId: string) {
  const rows = yield* sql<BlockedRow>`
    SELECT b.user_id, u.login, u.avatar_url
    FROM access_blocks b JOIN users u ON u.id = b.user_id WHERE b.tenant_id = ${tenantId}`;
  return rows.map(blockedView);
});

const teamOf = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, tenantId: string) {
  const now = Date.now();
  const members = yield* membersOf(sql, tenantId);
  const access = yield* accessOf(sql, tenantId, now);
  const tokens = yield* tokensOf(sql, tenantId, now);
  const blocked = yield* blockedOf(sql, tenantId);
  return { members, access, tokens, blocked };
});

const isKnownUser = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, userId: string) {
  const rows = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM users WHERE id = ${userId}`;
  return (rows[0]?.n ?? 0) > 0;
});

const blockUser = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
  blockedBy: string,
) {
  const known = yield* isKnownUser(sql, userId);
  if (!known) return false;
  const now = Date.now();
  yield* sql`INSERT INTO access_blocks (tenant_id, user_id, blocked_by, blocked_at)
    VALUES (${tenantId}, ${userId}, ${blockedBy}, ${now})
    ON CONFLICT (tenant_id, user_id) DO NOTHING`;
  yield* sql`UPDATE api_tokens SET revoked_at = ${now}
    WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND revoked_at IS NULL`;
  return true;
});

const unblockUser = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
) {
  const rows = yield* sql<{ user_id: string }>`DELETE FROM access_blocks
    WHERE tenant_id = ${tenantId} AND user_id = ${userId} RETURNING user_id`;
  return rows.length > 0;
});

export const teamRosterQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): RosterQueries => ({
  team: (tenantId) => wrap(teamOf(sql, tenantId)),
  block: (tenantId, userId, blockedBy) => wrap(blockUser(sql, tenantId, userId, blockedBy)),
  unblock: (tenantId, userId) => wrap(unblockUser(sql, tenantId, userId)),
});
