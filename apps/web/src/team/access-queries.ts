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

export const teamAccessQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): AccessQueries => {
  const findTenantByLogin = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: TenantRow,
    execute: (login) =>
      sql`SELECT * FROM tenants WHERE lower(login) = ${login.toLowerCase()} AND installation_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1`,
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
          yield* revokeIdleTokens(sql, tenantId, userId);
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
          WHERE a.user_id = ${userId} AND ${liveRepoAccess(sql, Date.now())}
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
    revokeIdleTokens: (tenantId, userId) => wrap(revokeIdleTokens(sql, tenantId, userId)),
  };
};
