import type { ApiToken } from "@warmbuild/api";
import { randomToken, sha256Hex } from "@warmbuild/backend/crypto";
import { ApiTokenRow, WriteRuleRow } from "@warmbuild/backend/tenants";
import { Effect, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { Store, StoreWrap } from "./store.ts";

type TokenQueries = Pick<
  Store["Service"],
  "tokens" | "createToken" | "revokeToken" | "rules" | "setRules"
>;

const TokenWithUser = Schema.Struct({ ...ApiTokenRow.fields, created_by: Schema.String });

const tokenView = (t: ApiTokenRow & { created_by?: string }): ApiToken => ({
  id: t.id,
  name: t.name,
  canWrite: t.can_write === 1,
  createdBy: t.created_by ?? t.user_id,
  createdAt: t.created_at,
  expiresAt: t.expires_at,
  lastUsedAt: t.last_used_at,
});

export const storeTokenQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): TokenQueries => ({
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
});
