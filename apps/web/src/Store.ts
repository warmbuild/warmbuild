import type { ApiToken, Quotas, Tenant, TenantSummary, WriteRule } from "@warmbuild/api";
import { randomToken, sha256Hex } from "@warmbuild/backend/crypto";
import { ApiTokenRow, TenantRow, WriteRuleRow } from "@warmbuild/backend/Tenants";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { GitHubInstallation, GitHubUser } from "./GitHub.ts";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  cause: Schema.Defect(),
}) {}

export type Role = "admin" | "member";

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

const tokenView = (t: ApiTokenRow & { created_by?: string }): ApiToken => ({
  id: t.id,
  name: t.name,
  canWrite: t.can_write === 1,
  createdBy: t.created_by ?? t.user_id,
  createdAt: t.created_at,
  expiresAt: t.expires_at,
  lastUsedAt: t.last_used_at,
});

const TokenWithUser = Schema.Struct({ ...ApiTokenRow.fields, created_by: Schema.String });
const TenantWithRole = Schema.Struct({
  ...TenantRow.fields,
  role: Schema.Literals(["admin", "member"]),
});
const TenantWithMembers = Schema.Struct({
  ...TenantRow.fields,
  members: Schema.Number,
  credit_cents: Schema.Number,
});

// A tenant the upsert just created, and whether the auto-approve setting approved it.
export interface NewTenant {
  readonly id: string;
  readonly login: string;
  readonly approved: boolean;
}
const AuditRow = Schema.Struct({
  id: Schema.Number,
  at: Schema.Number,
  admin_id: Schema.String,
  // The admin's GitHub login, when they signed in to the dashboard; null for "github" and "auto".
  admin_login: Schema.NullOr(Schema.String),
  action: Schema.String,
  tenant_id: Schema.NullOr(Schema.String),
  detail: Schema.String,
});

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
    // The user's role on the tenant: admin for the site admin, else their membership.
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
    readonly auditLog: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<typeof AuditRow.Type>, StoreError>;
  }
>()("warmbuild/WebStore") {
  static readonly layer = Layer.effect(
    Store,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const wrap = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.mapError((cause) => new StoreError({ cause })));

      const findTenant = SqlSchema.findOneOption({
        Request: Schema.String,
        Result: TenantRow,
        execute: (id) => sql`SELECT * FROM tenants WHERE id = ${id}`,
      });

      // A new tenant starts approved when the auto_approve setting is on (migrations/0007); an
      // existing one keeps its status.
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
        autoApprove: wrap(
          sql<{ value: string }>`SELECT value FROM settings WHERE key = 'auto_approve'`.pipe(
            Effect.map((rows) => rows[0]?.value === "1"),
          ),
        ),
        setAutoApprove: (on, adminId) =>
          wrap(
            sql`INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('auto_approve', ${on ? "1" : "0"}, ${adminId}, ${Date.now()})
                ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`.pipe(
              Effect.asVoid,
            ),
          ),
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
            })(userId).pipe(
              Effect.map((rows) =>
                rows.map((r) => ({
                  id: r.id,
                  login: r.login,
                  accountType: r.account_type,
                  status: r.status,
                  role: r.role,
                })),
              ),
            ),
          ),
        access: (user, tenantId) =>
          wrap(
            Effect.gen(function* () {
              const tenant = yield* findTenant(tenantId);
              if (Option.isNone(tenant)) return Option.none();
              if (user.isAdmin)
                return Option.some({ tenant: tenant.value, role: "admin" as const });
              const rows = yield* sql<{
                role: Role;
              }>`SELECT role FROM memberships WHERE user_id = ${user.userId} AND tenant_id = ${tenantId}`;
              const role = rows[0]?.role;
              // A member an admin revoked on the team page has no access; admins cannot be revoked there.
              if (role === "member") {
                const blocked = yield* sql<{
                  n: number;
                }>`SELECT COUNT(*) AS n FROM access_blocks WHERE tenant_id = ${tenantId} AND user_id = ${user.userId}`;
                if ((blocked[0]?.n ?? 0) > 0) return Option.none();
              }
              return role ? Option.some({ tenant: tenant.value, role }) : Option.none();
            }),
          ),
        tokens: (tenantId) =>
          wrap(
            SqlSchema.findAll({
              Request: Schema.String,
              Result: TokenWithUser,
              execute: (id) =>
                sql`SELECT k.*, COALESCE(u.login, k.user_id) AS created_by FROM api_tokens k LEFT JOIN users u ON u.id = k.user_id
                    WHERE k.tenant_id = ${id} AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ${Date.now()}) ORDER BY k.created_at DESC`,
            })(tenantId).pipe(Effect.map((rows) => rows.map(tokenView))),
          ),
        createToken: (tenantId, userId, options) =>
          wrap(
            Effect.gen(function* () {
              const token = randomToken("wbt_");
              const id = randomToken("tok_", 9);
              const now = Date.now();
              const hash = yield* Effect.promise(() => sha256Hex(token));
              yield* sql`INSERT INTO api_tokens (id, tenant_id, user_id, name, hash, can_write, created_at, expires_at, scope)
                VALUES (${id}, ${tenantId}, ${userId}, ${options.name}, ${hash}, ${options.canWrite ? 1 : 0}, ${now}, ${options.expiresAt}, ${options.scope ?? "account"})`;
              const users = yield* sql<{
                login: string;
              }>`SELECT login FROM users WHERE id = ${userId}`;
              return {
                token,
                apiToken: {
                  id,
                  name: options.name,
                  canWrite: options.canWrite,
                  createdBy: users[0]?.login ?? userId,
                  createdAt: now,
                  expiresAt: options.expiresAt,
                  lastUsedAt: null,
                },
              };
            }),
          ),
        revokeToken: (tenantId, tokenId) =>
          wrap(
            Effect.gen(function* () {
              const rows = yield* sql<{
                id: string;
              }>`UPDATE api_tokens SET revoked_at = ${Date.now()} WHERE id = ${tokenId} AND tenant_id = ${tenantId} AND revoked_at IS NULL RETURNING id`;
              return rows.length > 0;
            }),
          ),
        rules: (tenantId) =>
          wrap(
            SqlSchema.findAll({
              Request: Schema.String,
              Result: WriteRuleRow,
              execute: (id) => sql`SELECT * FROM write_rules WHERE tenant_id = ${id} ORDER BY id`,
            })(tenantId).pipe(
              Effect.map((rows) => rows.map((r) => ({ repository: r.repository, ref: r.ref }))),
            ),
          ),
        setRules: (tenantId, rules) =>
          wrap(
            Effect.gen(function* () {
              const now = Date.now();
              yield* sql`DELETE FROM write_rules WHERE tenant_id = ${tenantId}`;
              for (const r of rules) {
                yield* sql`INSERT INTO write_rules (tenant_id, repository, ref, created_at) VALUES (${tenantId}, ${r.repository}, ${r.ref}, ${now})`;
              }
            }),
          ),
        allTenants: wrap(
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
        audit: (e) =>
          wrap(
            sql`INSERT INTO admin_audit (at, admin_id, action, tenant_id, detail) VALUES (${Date.now()}, ${e.adminId}, ${e.action}, ${e.tenantId}, ${JSON.stringify(e.detail ?? {})})`.pipe(
              Effect.asVoid,
            ),
          ),
        auditLog: (limit) =>
          wrap(
            SqlSchema.findAll({
              Request: Schema.Number,
              Result: AuditRow,
              execute: (n) => sql`SELECT a.*, u.login AS admin_login FROM admin_audit a
                LEFT JOIN users u ON u.id = a.admin_id ORDER BY a.at DESC, a.id DESC LIMIT ${n}`,
            })(limit),
          ),
      };
    }),
  );
}
