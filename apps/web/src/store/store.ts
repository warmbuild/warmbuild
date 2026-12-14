import type { ApiToken, Quotas, Tenant, TenantSummary, WriteRule } from "@warmbuild/api";
import { TenantRow } from "@warmbuild/backend/tenants";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { GitHubInstallation, GitHubUser } from "../github/github.ts";
import { type AuditEntryRow, storeAdminQueries } from "./admin-queries.ts";
import { storeTenantQueries } from "./tenant-queries.ts";
import { storeTokenQueries } from "./token-queries.ts";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  cause: Schema.Defect(),
}) {}

export type Role = "admin" | "member";

export type StoreWrap = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, StoreError, R>;

export const wrapStoreError: StoreWrap = (effect) =>
  effect.pipe(Effect.mapError((cause) => new StoreError({ cause })));

export const tenantView = (row: TenantRow): Tenant => ({
  id: row.id,
  login: row.login,
  accountType: row.account_type,
  status: row.status,
  regions: row.regions,
  quotas: {
    storageBytes: row.quota_storage_bytes,
    egressBytes: row.quota_egress_bytes,
    ops: row.quota_ops,
  },
  usage: {
    storageBytes: row.usage_storage_bytes,
    egressBytes: row.usage_egress_bytes,
    ops: row.usage_ops,
  },
  overQuota: row.over_quota,
  usageSweptAt: row.usage_swept_at,
  installed: row.installation_id !== null,
  createdAt: row.created_at,
  inviteCode: row.invite_code ?? null,
});

const TenantWithMembers = Schema.Struct({
  ...TenantRow.fields,
  members: Schema.Number,
  credit_cents: Schema.Number,
});

const tenantWithMembersView = (row: typeof TenantWithMembers.Type) => ({
  ...tenantView(new TenantRow(row)),
  members: row.members,
  creditCents: row.credit_cents,
});

const findAllTenants = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.Void,
    Result: TenantWithMembers,
    execute: () => sql`SELECT t.*,
        (SELECT COUNT(*) FROM memberships m WHERE m.tenant_id = t.id) AS members,
        (SELECT COALESCE(SUM(c.amount_cents), 0) FROM credit_ledger c
          WHERE c.tenant_id = t.id) AS credit_cents
      FROM tenants t
      ORDER BY CASE t.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
        t.created_at DESC`,
  });

const allTenantsWithMembers = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const rows = yield* findAllTenants(sql)(undefined);
  return rows.map(tenantWithMembersView);
});

export interface NewTenant {
  readonly id: string;
  readonly login: string;
  readonly approved: boolean;
}

export class Store extends Context.Service<
  Store,
  {
    readonly signIn: (
      user: GitHubUser,
      memberships: ReadonlyArray<{
        readonly installation: GitHubInstallation;
        readonly role: Role;
      }>,
    ) => Effect.Effect<
      { readonly tenants: ReadonlyArray<NewTenant>; readonly newUser: boolean },
      StoreError
    >;
    readonly installed: (
      installation: GitHubInstallation,
    ) => Effect.Effect<Option.Option<NewTenant>, StoreError>;
    readonly autoApprove: Effect.Effect<boolean, StoreError>;
    readonly setAutoApprove: (on: boolean, adminId: string) => Effect.Effect<void, StoreError>;
    readonly uninstalled: (
      installationId: string,
    ) => Effect.Effect<Option.Option<string>, StoreError>;
    readonly tenant: (tenantId: string) => Effect.Effect<Option.Option<TenantRow>, StoreError>;
    readonly tenantsOf: (userId: string) => Effect.Effect<ReadonlyArray<TenantSummary>, StoreError>;
    readonly access: (
      user: { readonly userId: string; readonly isAdmin: boolean },
      tenantId: string,
    ) => Effect.Effect<
      Option.Option<{ readonly tenant: TenantRow; readonly role: Role }>,
      StoreError
    >;
    readonly tokens: (tenantId: string) => Effect.Effect<ReadonlyArray<ApiToken>, StoreError>;
    readonly createToken: (
      tenantId: string,
      userId: string,
      options: {
        readonly name: string;
        readonly canWrite: boolean;
        readonly expiresAt: number | null;
        readonly scope?: "account" | "repositories";
      },
    ) => Effect.Effect<{ readonly token: string; readonly apiToken: ApiToken }, StoreError>;
    readonly revokeToken: (tenantId: string, tokenId: string) => Effect.Effect<boolean, StoreError>;
    readonly rules: (tenantId: string) => Effect.Effect<ReadonlyArray<WriteRule>, StoreError>;
    readonly setRules: (
      tenantId: string,
      rules: ReadonlyArray<WriteRule>,
    ) => Effect.Effect<void, StoreError>;
    readonly allTenants: Effect.Effect<
      ReadonlyArray<Tenant & { readonly members: number; readonly creditCents: number }>,
      StoreError
    >;
    readonly setStatus: (
      tenantId: string,
      status: TenantRow["status"],
    ) => Effect.Effect<Option.Option<TenantRow>, StoreError>;
    readonly setQuotas: (
      tenantId: string,
      quotas: Quotas,
    ) => Effect.Effect<Option.Option<TenantRow>, StoreError>;
    readonly audit: (entry: {
      readonly adminId: string;
      readonly action: string;
      readonly tenantId: string | null;
      readonly detail: unknown;
    }) => Effect.Effect<void, StoreError>;
    readonly auditLog: (limit: number) => Effect.Effect<ReadonlyArray<AuditEntryRow>, StoreError>;
  }
>()("warmbuild/WebStore") {
  static readonly layer = Layer.effect(
    Store,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const allTenants = wrapStoreError(allTenantsWithMembers(sql));
      return {
        ...storeTenantQueries(sql, wrapStoreError),
        ...storeTokenQueries(sql, wrapStoreError),
        ...storeAdminQueries(sql, wrapStoreError),
        allTenants,
      };
    }),
  );
}
