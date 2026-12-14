import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const liveRepoAccess = (sql: SqlClient.SqlClient, now: number) =>
  sql`a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > ${now})`;

const hasLiveRepoAccess = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
  now: number,
) {
  const rows = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM repo_access a
    WHERE a.tenant_id = ${tenantId} AND a.user_id = ${userId} AND ${liveRepoAccess(sql, now)}`;
  return (rows[0]?.n ?? 0) > 0;
});

export const revokeIdleTokens = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
) {
  const now = Date.now();
  const hasAccess = yield* hasLiveRepoAccess(sql, tenantId, userId, now);
  if (hasAccess) return 0;
  const rows = yield* sql<{ id: string }>`UPDATE api_tokens SET revoked_at = ${now}
    WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND scope = 'repositories'
      AND revoked_at IS NULL RETURNING id`;
  return rows.length;
});
