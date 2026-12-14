import { TenantRow } from "@warmbuild/backend/tenants";
import { Effect, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { liveRepoAccess, revokeIdleTokens } from "./repo-access-sql.ts";
import type { StoreWrap } from "../store/store.ts";
import type { TeamStore } from "./team-store.ts";

type AccessQueries = Pick<
  TeamStore["Service"],
  | "tenantByLogin"
  | "grantGithub"
  | "dropGithub"
  | "touchChecked"
  | "accessOf"
  | "isBlocked"
  | "staleGithub"
  | "revokeIdleTokens"
>;

interface TenantAccessRow {
  readonly tenant_id: string;
  readonly login: string;
  readonly status: "pending" | "approved" | "revoked";
  readonly repository: string;
  readonly source: "github" | "invite";
  readonly expires_at: number | null;
}

interface StaleGithubRow {
  readonly tenant_id: string;
  readonly user_id: string;
  readonly repository: string;
  readonly installation_id: string | null;
}

const tenantAccessView = (access: TenantAccessRow) => ({
  tenantId: access.tenant_id,
  tenant: access.login,
  status: access.status,
  repository: access.repository,
  source: access.source,
  expiresAt: access.expires_at,
});

const staleGithubView = (stale: StaleGithubRow) => ({
  tenantId: stale.tenant_id,
  userId: stale.user_id,
  repository: stale.repository,
  installationId: stale.installation_id,
});

const findTenantByLogin = (sql: SqlClient.SqlClient) =>
  SqlSchema.findOneOption({
    Request: Schema.String,
    Result: TenantRow,
    execute: (login) => sql`SELECT * FROM tenants
      WHERE lower(login) = ${login.toLowerCase()} AND installation_id IS NOT NULL
      ORDER BY updated_at DESC LIMIT 1`,
  });

const grantGithub = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
  repository: string,
) {
  const now = Date.now();
  yield* sql`INSERT INTO repo_access
      (tenant_id, user_id, repository, source, created_at, checked_at)
    VALUES (${tenantId}, ${userId}, ${repository.toLowerCase()}, 'github', ${now}, ${now})
    ON CONFLICT (tenant_id, user_id, repository, source) DO UPDATE SET
      checked_at = excluded.checked_at, revoked_at = NULL`;
});

const dropGithub = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
  repository: string,
) {
  const now = Date.now();
  yield* sql`UPDATE repo_access SET revoked_at = ${now}, checked_at = ${now}
    WHERE tenant_id = ${tenantId} AND user_id = ${userId}
      AND repository = ${repository.toLowerCase()} AND source = 'github' AND revoked_at IS NULL`;
  yield* revokeIdleTokens(sql, tenantId, userId);
});

const touchChecked = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
  repository: string,
) {
  const now = Date.now();
  yield* sql`UPDATE repo_access SET checked_at = ${now}
    WHERE tenant_id = ${tenantId} AND user_id = ${userId} AND repository = ${repository}
      AND source = 'github'`;
});

const accessOf = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, userId: string) {
  const now = Date.now();
  const rows = yield* sql<TenantAccessRow>`
    SELECT a.tenant_id, t.login, t.status, a.repository, a.source, a.expires_at
    FROM repo_access a JOIN tenants t ON t.id = a.tenant_id
    WHERE a.user_id = ${userId} AND ${liveRepoAccess(sql, now)}
      AND NOT EXISTS (SELECT 1 FROM access_blocks b
        WHERE b.tenant_id = a.tenant_id AND b.user_id = a.user_id)
    ORDER BY a.tenant_id, a.repository`;
  return rows.map(tenantAccessView);
});

const isBlocked = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
) {
  const rows = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM access_blocks
    WHERE tenant_id = ${tenantId} AND user_id = ${userId}`;
  return (rows[0]?.n ?? 0) > 0;
});

const staleGithub = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  before: number,
  limit: number,
) {
  const rows = yield* sql<StaleGithubRow>`
    SELECT a.tenant_id, a.user_id, a.repository, t.installation_id
    FROM repo_access a JOIN tenants t ON t.id = a.tenant_id
    WHERE a.source = 'github' AND a.revoked_at IS NULL AND a.checked_at < ${before}
    ORDER BY a.checked_at LIMIT ${limit}`;
  return rows.map(staleGithubView);
});

export const teamAccessQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): AccessQueries => {
  const tenantByLogin = findTenantByLogin(sql);
  return {
    tenantByLogin: (login) => wrap(tenantByLogin(login)),
    grantGithub: (tenantId, userId, repository) =>
      wrap(grantGithub(sql, tenantId, userId, repository)),
    dropGithub: (tenantId, userId, repository) =>
      wrap(dropGithub(sql, tenantId, userId, repository)),
    touchChecked: (tenantId, userId, repository) =>
      wrap(touchChecked(sql, tenantId, userId, repository)),
    accessOf: (userId) => wrap(accessOf(sql, userId)),
    isBlocked: (tenantId, userId) => wrap(isBlocked(sql, tenantId, userId)),
    staleGithub: (before, limit) => wrap(staleGithub(sql, before, limit)),
    revokeIdleTokens: (tenantId, userId) => wrap(revokeIdleTokens(sql, tenantId, userId)),
  };
};
