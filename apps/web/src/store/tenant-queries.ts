import { TenantRow } from "@warmbuild/backend/tenants";
import { Effect, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { GitHubInstallation } from "../github/github.ts";
import type { NewTenant, Role, Store, StoreWrap } from "./store.ts";

type TenantQueries = Pick<
  Store["Service"],
  | "signIn"
  | "installed"
  | "uninstalled"
  | "tenant"
  | "tenantsOf"
  | "access"
  | "setStatus"
  | "setQuotas"
>;

const TenantWithRole = Schema.Struct({
  ...TenantRow.fields,
  role: Schema.Literals(["admin", "member"]),
});

const summaryOf = (r: typeof TenantWithRole.Type) => ({
  id: r.id,
  login: r.login,
  accountType: r.account_type,
  status: r.status,
  role: r.role,
});

export const storeTenantQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): TenantQueries => {
  const findTenant = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: TenantRow,
    execute: (id) => sql`SELECT * FROM tenants WHERE id = ${id}`,
  });

  const upsertTenant = (i: GitHubInstallation, now: number) =>
    sql<{
      id: string;
      login: string;
      status: string;
      created_at: number;
    }>`INSERT INTO tenants (id, login, account_type, installation_id, status, created_at, updated_at)
        VALUES (${i.account.id}, ${i.account.login}, ${i.account.type}, ${i.id},
          CASE WHEN (SELECT value FROM settings WHERE key = 'auto_approve') = '1' THEN 'approved' ELSE 'pending' END, ${now}, ${now})
        ON CONFLICT (id) DO UPDATE SET login = excluded.login, installation_id = excluded.installation_id, updated_at = excluded.updated_at
        RETURNING id, login, status, created_at`.pipe(
      Effect.map((rows) =>
        Option.fromNullishOr(rows[0]).pipe(
          Option.filter((r) => r.created_at === now),
          Option.map((r) => ({ id: r.id, login: r.login, approved: r.status === "approved" })),
        ),
      ),
    );

  const isBlockedMember = (tenantId: string, userId: string) =>
    sql<{
      n: number;
    }>`SELECT COUNT(*) AS n FROM access_blocks WHERE tenant_id = ${tenantId} AND user_id = ${userId}`.pipe(
      Effect.map((blocked) => (blocked[0]?.n ?? 0) > 0),
    );

  return {
    signIn: (user, memberships) =>
      wrap(
        Effect.gen(function* () {
          const now = Date.now();
          const users = yield* sql<{
            created_at: number;
          }>`INSERT INTO users (id, login, name, avatar_url, created_at, last_login_at)
            VALUES (${user.id}, ${user.login}, ${user.name}, ${user.avatarUrl}, ${now}, ${now})
            ON CONFLICT (id) DO UPDATE SET login = excluded.login, name = excluded.name, avatar_url = excluded.avatar_url, last_login_at = excluded.last_login_at
            RETURNING created_at`;
          const created: Array<NewTenant> = [];
          for (const m of memberships) {
            const t = yield* upsertTenant(m.installation, now);
            if (Option.isSome(t)) created.push(t.value);
          }
          yield* sql`DELETE FROM memberships WHERE user_id = ${user.id}`;
          for (const m of memberships) {
            yield* sql`INSERT INTO memberships (user_id, tenant_id, role, created_at) VALUES (${user.id}, ${m.installation.account.id}, ${m.role}, ${now})`;
          }
          return { tenants: created, newUser: users[0]?.created_at === now };
        }),
      ),
    installed: (installation) => wrap(upsertTenant(installation, Date.now())),
    uninstalled: (installationId) =>
      wrap(
        Effect.gen(function* () {
          const rows = yield* sql<{
            id: string;
          }>`SELECT id FROM tenants WHERE installation_id = ${installationId}`;
          yield* sql`UPDATE tenants SET installation_id = NULL, updated_at = ${Date.now()} WHERE installation_id = ${installationId}`;
          return Option.fromNullishOr(rows[0]?.id);
        }),
      ),
    tenant: (tenantId) => wrap(findTenant(tenantId)),
    tenantsOf: (userId) =>
      wrap(
        SqlSchema.findAll({
          Request: Schema.String,
          Result: TenantWithRole,
          execute: (
            id,
          ) => sql`SELECT t.*, m.role FROM tenants t JOIN memberships m ON m.tenant_id = t.id WHERE m.user_id = ${id}
            AND (m.role = 'admin' OR NOT EXISTS (SELECT 1 FROM access_blocks b WHERE b.tenant_id = t.id AND b.user_id = m.user_id)) ORDER BY t.login`,
        })(userId).pipe(Effect.map((rows) => rows.map(summaryOf))),
      ),
    access: (user, tenantId) =>
      wrap(
        Effect.gen(function* () {
          const tenant = yield* findTenant(tenantId);
          if (Option.isNone(tenant)) return Option.none();
          if (user.isAdmin) return Option.some({ tenant: tenant.value, role: "admin" as const });
          const rows = yield* sql<{
            role: Role;
          }>`SELECT role FROM memberships WHERE user_id = ${user.userId} AND tenant_id = ${tenantId}`;
          const role = rows[0]?.role;
          if (role === "member") {
            const blocked = yield* isBlockedMember(tenantId, user.userId);
            if (blocked) return Option.none();
          }
          return role ? Option.some({ tenant: tenant.value, role }) : Option.none();
        }),
      ),
    setStatus: (tenantId, status) =>
      wrap(
        sql`UPDATE tenants SET status = ${status}, updated_at = ${Date.now()} WHERE id = ${tenantId}`.pipe(
          Effect.andThen(findTenant(tenantId)),
        ),
      ),
    setQuotas: (tenantId, q) =>
      wrap(
        sql`UPDATE tenants SET quota_storage_bytes = ${q.storageBytes}, quota_egress_bytes = ${q.egressBytes}, quota_ops = ${q.ops}, updated_at = ${Date.now()} WHERE id = ${tenantId}`.pipe(
          Effect.andThen(findTenant(tenantId)),
        ),
      ),
  };
};
