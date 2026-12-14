import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { liveRepoAccess } from "./repo-access-sql.ts";
import { DAY_MS } from "../sessions.ts";
import type { StoreWrap } from "../store/store.ts";
import type { TeamStore } from "./team-store.ts";

type RosterQueries = Pick<TeamStore["Service"], "team" | "block" | "unblock">;

const REVOKED_TOKENS_SHOWN_DAYS = 90;

const membersOf = (sql: SqlClient.SqlClient, tenantId: string) =>
  sql<{
    user_id: string;
    login: string;
    avatar_url: string | null;
    role: "admin" | "member";
  }>`
    SELECT m.user_id, u.login, u.avatar_url, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ${tenantId}`.pipe(
    Effect.map((rows) =>
      rows.map((m) => ({
        userId: m.user_id,
        login: m.login,
        avatarUrl: m.avatar_url,
        role: m.role,
      })),
    ),
  );

const accessOf = (sql: SqlClient.SqlClient, tenantId: string, now: number) =>
  sql<{
    user_id: string;
    login: string;
    avatar_url: string | null;
    repository: string;
    source: "github" | "invite";
    expires_at: number | null;
  }>`
    SELECT a.user_id, u.login, u.avatar_url, a.repository, a.source, a.expires_at FROM repo_access a JOIN users u ON u.id = a.user_id
    WHERE a.tenant_id = ${tenantId} AND ${liveRepoAccess(sql, now)} ORDER BY a.repository`.pipe(
    Effect.map((rows) =>
      rows.map((a) => ({
        userId: a.user_id,
        login: a.login,
        avatarUrl: a.avatar_url,
        repository: a.repository,
        source: a.source,
        expiresAt: a.expires_at,
      })),
    ),
  );

const tokensOf = (sql: SqlClient.SqlClient, tenantId: string, now: number) =>
  sql<{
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
    WHERE k.tenant_id = ${tenantId} AND (k.revoked_at IS NULL OR k.last_used_at > ${now - REVOKED_TOKENS_SHOWN_DAYS * DAY_MS})`.pipe(
    Effect.map((rows) =>
      rows.map((t) => ({
        id: t.id,
        userId: t.user_id,
        login: t.login,
        avatarUrl: t.avatar_url,
        lastUsedAt: t.last_used_at,
        live: t.live === 1,
      })),
    ),
  );

const blockedOf = (sql: SqlClient.SqlClient, tenantId: string) =>
  sql<{
    user_id: string;
    login: string;
    avatar_url: string | null;
  }>`
    SELECT b.user_id, u.login, u.avatar_url FROM access_blocks b JOIN users u ON u.id = b.user_id WHERE b.tenant_id = ${tenantId}`.pipe(
    Effect.map((rows) =>
      rows.map((b) => ({
        userId: b.user_id,
        login: b.login,
        avatarUrl: b.avatar_url,
      })),
    ),
  );

export const teamRosterQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): RosterQueries => ({
  team: (tenantId) =>
    wrap(
      Effect.gen(function* () {
        const now = Date.now();
        const members = yield* membersOf(sql, tenantId);
        const access = yield* accessOf(sql, tenantId, now);
        const tokens = yield* tokensOf(sql, tenantId, now);
        const blocked = yield* blockedOf(sql, tenantId);
        return { members, access, tokens, blocked };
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
});
