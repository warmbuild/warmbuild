import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

export const TenantStatus = Schema.Literals(["pending", "approved", "revoked"]);
export type TenantStatus = typeof TenantStatus.Type;

export const Region = Schema.Literals(["enam", "wnam", "weur", "eeur", "apac", "oc"]);
export type Region = typeof Region.Type;
export const defaultRegions: ReadonlyArray<Region> = ["enam"];

export const Quota = Schema.Literals(["storage", "egress", "ops"]);
export type Quota = typeof Quota.Type;

export class TenantRow extends Schema.Class<TenantRow>("TenantRow")({
  id: Schema.String,
  login: Schema.String,
  account_type: Schema.String,
  installation_id: Schema.NullOr(Schema.String),
  status: TenantStatus,
  regions: Schema.fromJsonString(Schema.Array(Region)),
  quota_storage_bytes: Schema.Number,
  quota_egress_bytes: Schema.Number,
  quota_ops: Schema.Number,
  over_quota: Schema.NullOr(Quota),
  usage_storage_bytes: Schema.Number,
  usage_egress_bytes: Schema.Number,
  usage_ops: Schema.Number,
  usage_swept_at: Schema.NullOr(Schema.Number),
  invite_code: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.Number,
  updated_at: Schema.Number,
}) {}

export class WriteRuleRow extends Schema.Class<WriteRuleRow>("WriteRuleRow")({
  id: Schema.Number,
  tenant_id: Schema.String,
  repository: Schema.String,
  ref: Schema.String,
  created_at: Schema.Number,
}) {}

export class ApiTokenRow extends Schema.Class<ApiTokenRow>("ApiTokenRow")({
  id: Schema.String,
  tenant_id: Schema.String,
  user_id: Schema.String,
  name: Schema.String,
  hash: Schema.String,
  can_write: Schema.Number,
  created_at: Schema.Number,
  expires_at: Schema.NullOr(Schema.Number),
  last_used_at: Schema.NullOr(Schema.Number),
  revoked_at: Schema.NullOr(Schema.Number),
  scope: Schema.String,
}) {}

export interface WriteRule {
  readonly repository: string;
  readonly ref: string;
}

export const defaultWriteRules: ReadonlyArray<WriteRule> = [{ repository: "*", ref: "@default" }];

export interface TenantRecord {
  readonly tenant: TenantRow;
  readonly rules: ReadonlyArray<WriteRule>;
}

const glob = (pattern: string, value: string) => {
  const re = new RegExp(
    "^" +
      pattern
        .split("*")
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*") +
      "$",
  );
  return re.test(value);
};

// `defaultBranch` is the repository's default branch when known; without it `@default` matches
// `main` and `master`.
export const ruleAllows = (
  rules: ReadonlyArray<WriteRule>,
  repository: string,
  ref: string,
  defaultBranch: string | undefined,
): boolean =>
  rules.some((rule) => {
    if (!glob(rule.repository.toLowerCase(), repository.toLowerCase())) return false;
    if (rule.ref === "@default") {
      return defaultBranch !== undefined
        ? ref === `refs/heads/${defaultBranch}`
        : ref === "refs/heads/main" || ref === "refs/heads/master";
    }
    return glob(rule.ref, ref);
  });

export class TenantStoreError extends Schema.TaggedError<TenantStoreError>()("TenantStoreError", {
  cause: Schema.Defect(),
}) {}

// A Worker isolate lives for many requests: the cache is dropped whole before it grows past this.
const MAX_CACHED_TENANTS = 10_000;

const toStoreError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError((cause) => new TenantStoreError({ cause })));

export class TenantDirectory extends Context.Service<
  TenantDirectory,
  {
    readonly get: (
      tenantId: string,
    ) => Effect.Effect<Option.Option<TenantRecord>, TenantStoreError>;
    readonly tokenByHash: (
      hash: string,
    ) => Effect.Effect<Option.Option<ApiTokenRow>, TenantStoreError>;
    readonly touchToken: (id: string) => Effect.Effect<void, TenantStoreError>;
    // `*` is the whole account (an invite); none when an admin revoked the developer.
    readonly isBlocked: (
      tenantId: string,
      userId: string,
    ) => Effect.Effect<boolean, TenantStoreError>;
    readonly repositoriesOf: (
      tenantId: string,
      userId: string,
    ) => Effect.Effect<ReadonlyArray<string>, TenantStoreError>;
  }
>()("warmbuild/TenantDirectory") {
  static readonly layer = (options: { readonly ttlMillis: number }) =>
    Layer.effect(
      TenantDirectory,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const findTenant = SqlSchema.findOneOption({
          Request: Schema.String,
          Result: TenantRow,
          execute: (id) => sql`SELECT * FROM tenants WHERE id = ${id}`,
        });
        const findRules = SqlSchema.findAll({
          Request: Schema.String,
          Result: WriteRuleRow,
          execute: (id) => sql`SELECT * FROM write_rules WHERE tenant_id = ${id} ORDER BY id`,
        });
        const findToken = SqlSchema.findOneOption({
          Request: Schema.String,
          Result: ApiTokenRow,
          execute: (hash) => sql`SELECT * FROM api_tokens WHERE hash = ${hash}`,
        });

        const cache = new Map<
          string,
          { readonly at: number; readonly value: Option.Option<TenantRecord> }
        >();

        const load = (tenantId: string) =>
          Effect.gen(function* () {
            const tenant = yield* findTenant(tenantId);
            if (Option.isNone(tenant)) return Option.none<TenantRecord>();
            const rows = yield* findRules(tenantId);
            const rules =
              rows.length > 0
                ? rows.map((r) => ({ repository: r.repository, ref: r.ref }))
                : defaultWriteRules;
            return Option.some({ tenant: tenant.value, rules });
          });

        const touchToken = Effect.fnUntraced(function* (id: string) {
          yield* sql`UPDATE api_tokens SET last_used_at = ${Date.now()} WHERE id = ${id}`;
        }, toStoreError);

        // An admin of the tenant is never blocked from it.
        const isBlocked = Effect.fnUntraced(function* (tenantId: string, userId: string) {
          const rows = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM access_blocks b
              WHERE b.tenant_id = ${tenantId} AND b.user_id = ${userId}
                AND NOT EXISTS (SELECT 1 FROM memberships m
                  WHERE m.tenant_id = b.tenant_id AND m.user_id = b.user_id
                    AND m.role = 'admin')`;
          return (rows[0]?.n ?? 0) > 0;
        }, toStoreError);

        const repositoriesOf = Effect.fnUntraced(function* (tenantId: string, userId: string) {
          const rows = yield* sql<{ repository: string }>`SELECT DISTINCT a.repository
              FROM repo_access a
              WHERE a.tenant_id = ${tenantId} AND a.user_id = ${userId}
                AND a.revoked_at IS NULL
                AND (a.expires_at IS NULL OR a.expires_at > ${Date.now()})
                AND NOT EXISTS (SELECT 1 FROM access_blocks b
                  WHERE b.tenant_id = a.tenant_id AND b.user_id = a.user_id)
              ORDER BY a.repository`;
          return rows.map((row) => row.repository);
        }, toStoreError);

        return {
          get: (tenantId) =>
            Effect.gen(function* () {
              const now = Date.now();
              const hit = cache.get(tenantId);
              if (hit && now - hit.at < options.ttlMillis) return hit.value;
              const value = yield* toStoreError(load(tenantId));
              if (cache.size > MAX_CACHED_TENANTS) cache.clear();
              cache.set(tenantId, { at: now, value });
              return value;
            }),
          tokenByHash: (hash) => toStoreError(findToken(hash)),
          touchToken,
          isBlocked,
          repositoriesOf,
        };
      }),
    );
}
