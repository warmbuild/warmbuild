import { TenantRow } from "@warmbuild/backend/tenants";
import { Effect, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { GitHubInstallation, GitHubUser } from "../github/github.ts";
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

type Membership = Parameters<Store["Service"]["signIn"]>[1][number];

const TenantWithRole = Schema.Struct({
  ...TenantRow.fields,
  role: Schema.Literals(["admin", "member"]),
});

const summaryOf = (row: typeof TenantWithRole.Type) => ({
  id: row.id,
  login: row.login,
  accountType: row.account_type,
  status: row.status,
  role: row.role,
});

interface UpsertedTenant {
  readonly id: string;
  readonly login: string;
  readonly status: string;
  readonly created_at: number;
}

// The upsert reports a tenant as new only when this call inserted it, at `now`.
const newTenantOf = (rows: ReadonlyArray<UpsertedTenant>, now: number) =>
  Option.fromNullishOr(rows[0]).pipe(
    Option.filter((row) => row.created_at === now),
    Option.map((row): NewTenant => ({
      id: row.id,
      login: row.login,
      approved: row.status === "approved",
    })),
  );

const upsertTenant = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  installation: GitHubInstallation,
  now: number,
) {
  const { account } = installation;
  const rows = yield* sql<UpsertedTenant>`INSERT INTO tenants
      (id, login, account_type, installation_id, status, created_at, updated_at)
    VALUES (${account.id}, ${account.login}, ${account.type}, ${installation.id},
      CASE WHEN (SELECT value FROM settings WHERE key = 'auto_approve') = '1'
        THEN 'approved' ELSE 'pending' END,
      ${now}, ${now})
    ON CONFLICT (id) DO UPDATE SET login = excluded.login,
      installation_id = excluded.installation_id, updated_at = excluded.updated_at
    RETURNING id, login, status, created_at`;
  return newTenantOf(rows, now);
});

const isBlockedMember = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
) {
  const rows = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM access_blocks
    WHERE tenant_id = ${tenantId} AND user_id = ${userId}`;
  return (rows[0]?.n ?? 0) > 0;
});

const upsertUser = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  user: GitHubUser,
  now: number,
) {
  const rows = yield* sql<{ created_at: number }>`INSERT INTO users
      (id, login, name, avatar_url, created_at, last_login_at)
    VALUES (${user.id}, ${user.login}, ${user.name}, ${user.avatarUrl}, ${now}, ${now})
    ON CONFLICT (id) DO UPDATE SET login = excluded.login, name = excluded.name,
      avatar_url = excluded.avatar_url, last_login_at = excluded.last_login_at
    RETURNING created_at`;
  return rows[0]?.created_at === now;
});

const upsertTenants = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  memberships: ReadonlyArray<Membership>,
  now: number,
) {
  const created: Array<NewTenant> = [];
  for (const membership of memberships) {
    const tenant = yield* upsertTenant(sql, membership.installation, now);
    if (Option.isSome(tenant)) created.push(tenant.value);
  }
  return created;
});

const replaceMemberships = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  userId: string,
  memberships: ReadonlyArray<Membership>,
  now: number,
) {
  yield* sql`DELETE FROM memberships WHERE user_id = ${userId}`;
  for (const membership of memberships) {
    const tenantId = membership.installation.account.id;
    yield* sql`INSERT INTO memberships (user_id, tenant_id, role, created_at)
      VALUES (${userId}, ${tenantId}, ${membership.role}, ${now})`;
  }
});

const signIn = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  user: GitHubUser,
  memberships: ReadonlyArray<Membership>,
) {
  const now = Date.now();
  const newUser = yield* upsertUser(sql, user, now);
  const tenants = yield* upsertTenants(sql, memberships, now);
  yield* replaceMemberships(sql, user.id, memberships, now);
  return { tenants, newUser };
});

const uninstalled = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, installationId: string) {
  const rows = yield* sql<{ id: string }>`SELECT id FROM tenants
    WHERE installation_id = ${installationId}`;
  const now = Date.now();
  yield* sql`UPDATE tenants SET installation_id = NULL, updated_at = ${now}
    WHERE installation_id = ${installationId}`;
  return Option.fromNullishOr(rows[0]?.id);
});

const tenantsOf = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.String,
    Result: TenantWithRole,
    execute: (userId) => sql`SELECT t.*, m.role FROM tenants t
      JOIN memberships m ON m.tenant_id = t.id
      WHERE m.user_id = ${userId}
        AND (m.role = 'admin' OR NOT EXISTS (SELECT 1 FROM access_blocks b
          WHERE b.tenant_id = t.id AND b.user_id = m.user_id))
      ORDER BY t.login`,
  });

const membershipRole = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  userId: string,
  tenantId: string,
) {
  const rows = yield* sql<{ role: Role }>`SELECT role FROM memberships
    WHERE user_id = ${userId} AND tenant_id = ${tenantId}`;
  return rows[0]?.role;
});

export const storeTenantQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): TenantQueries => {
  const findTenant = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: TenantRow,
    execute: (id) => sql`SELECT * FROM tenants WHERE id = ${id}`,
  });
  const findTenantsOf = tenantsOf(sql);

  const access: TenantQueries["access"] = (user, tenantId) =>
    wrap(
      Effect.gen(function* () {
        const tenant = yield* findTenant(tenantId);
        if (Option.isNone(tenant)) return Option.none();
        if (user.isAdmin) return Option.some({ tenant: tenant.value, role: "admin" as const });
        const role = yield* membershipRole(sql, user.userId, tenantId);
        if (role === "member") {
          const blocked = yield* isBlockedMember(sql, tenantId, user.userId);
          if (blocked) return Option.none();
        }
        return role ? Option.some({ tenant: tenant.value, role }) : Option.none();
      }),
    );

  const setStatus: TenantQueries["setStatus"] = (tenantId, status) =>
    wrap(
      Effect.gen(function* () {
        const now = Date.now();
        yield* sql`UPDATE tenants SET status = ${status}, updated_at = ${now}
          WHERE id = ${tenantId}`;
        return yield* findTenant(tenantId);
      }),
    );

  const setQuotas: TenantQueries["setQuotas"] = (tenantId, quotas) =>
    wrap(
      Effect.gen(function* () {
        const now = Date.now();
        yield* sql`UPDATE tenants SET quota_storage_bytes = ${quotas.storageBytes},
          quota_egress_bytes = ${quotas.egressBytes}, quota_ops = ${quotas.ops},
          updated_at = ${now} WHERE id = ${tenantId}`;
        return yield* findTenant(tenantId);
      }),
    );

  return {
    signIn: (user, memberships) => wrap(signIn(sql, user, memberships)),
    installed: (installation) => wrap(upsertTenant(sql, installation, Date.now())),
    uninstalled: (installationId) => wrap(uninstalled(sql, installationId)),
    tenant: (tenantId) => wrap(findTenant(tenantId)),
    tenantsOf: (userId) => wrap(Effect.map(findTenantsOf(userId), (rows) => rows.map(summaryOf))),
    access,
    setStatus,
    setQuotas,
  };
};
