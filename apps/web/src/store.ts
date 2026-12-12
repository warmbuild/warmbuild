import type { ApiToken, Quotas, Tenant, TenantSummary, WriteRule } from "@warmbuild/api";
import { TenantRow } from "@warmbuild/backend/tenants";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { GitHubInstallation, GitHubUser } from "./github.ts";
import { type AuditEntryRow, storeAdminQueries } from "./store-admin-queries.ts";
import { storeTenantQueries } from "./store-tenant-queries.ts";
import { storeTokenQueries } from "./store-token-queries.ts";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  cause: Schema.Defect(),
}) {}

export type Role = "admin" | "member";

export type StoreWrap = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, StoreError, R>;

export const wrapStoreError: StoreWrap = (effect) =>
  effect.pipe(Effect.mapError((cause) => new StoreError({ cause })));

export const tenantView = (t: TenantRow): Tenant => ({
  id: t.id,
  login: t.login,
  accountType: t.account_type,
  status: t.status,
  regions: t.regions,
  quotas: {
    storageBytes: t.quota_storage_bytes,
    egressBytes: t.quota_egress_bytes,
    ops: t.quota_ops,
  },
  usage: {
    storageBytes: t.usage_storage_bytes,
    egressBytes: t.usage_egress_bytes,
    ops: t.usage_ops,
  },
  overQuota: t.over_quota,
  usageSweptAt: t.usage_swept_at,
  installed: t.installation_id !== null,
  createdAt: t.created_at,
  inviteCode: t.invite_code ?? null,
});

const TenantWithMembers = Schema.Struct({
  ...TenantRow.fields,
  members: Schema.Number,
  credit_cents: Schema.Number,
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
      const allTenants = wrapStoreError(
        SqlSchema.findAll({
          Request: Schema.Void,
          Result: TenantWithMembers,
          execute: () =>
            sql`SELECT t.*, (SELECT COUNT(*) FROM memberships m WHERE m.tenant_id = t.id) AS members,
                  (SELECT COALESCE(SUM(c.amount_cents), 0) FROM credit_ledger c WHERE c.tenant_id = t.id) AS credit_cents FROM tenants t
                ORDER BY CASE t.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, t.created_at DESC`,
        })(undefined).pipe(
          Effect.map((rows) =>
            rows.map((r) => ({
              ...tenantView(new TenantRow(r)),
              members: r.members,
              creditCents: r.credit_cents,
            })),
          ),
        ),
      );
      return {
        ...storeTenantQueries(sql, wrapStoreError),
        ...storeTokenQueries(sql, wrapStoreError),
        ...storeAdminQueries(sql, wrapStoreError),
        allTenants,
      };
    }),
  );
}
