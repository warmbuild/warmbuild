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

type NewTokenOptions = Parameters<Store["Service"]["createToken"]>[2];
type WriteRules = Parameters<Store["Service"]["setRules"]>[1];

const tokenView = (token: ApiTokenRow & { created_by?: string }): ApiToken => ({
  id: token.id,
  name: token.name,
  canWrite: token.can_write === 1,
  createdBy: token.created_by ?? token.user_id,
  createdAt: token.created_at,
  expiresAt: token.expires_at,
  lastUsedAt: token.last_used_at,
});

const ruleView = (rule: typeof WriteRuleRow.Type) => ({
  repository: rule.repository,
  ref: rule.ref,
});

const findLiveTokens = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.String,
    Result: TokenWithUser,
    execute: (id) => sql`SELECT k.*, COALESCE(u.login, k.user_id) AS created_by
      FROM api_tokens k LEFT JOIN users u ON u.id = k.user_id
      WHERE k.tenant_id = ${id} AND k.revoked_at IS NULL
        AND (k.expires_at IS NULL OR k.expires_at > ${Date.now()})
      ORDER BY k.created_at DESC`,
  });

const findRules = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.String,
    Result: WriteRuleRow,
    execute: (id) => sql`SELECT * FROM write_rules WHERE tenant_id = ${id} ORDER BY id`,
  });

const createToken = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  userId: string,
  options: NewTokenOptions,
) {
  const token = randomToken("wbt_");
  const id = randomToken("tok_", 9);
  const now = Date.now();
  const hash = yield* Effect.promise(() => sha256Hex(token));
  const canWrite = options.canWrite ? 1 : 0;
  const scope = options.scope ?? "account";
  yield* sql`INSERT INTO api_tokens
      (id, tenant_id, user_id, name, hash, can_write, created_at, expires_at, scope)
    VALUES (${id}, ${tenantId}, ${userId}, ${options.name}, ${hash}, ${canWrite}, ${now},
      ${options.expiresAt}, ${scope})`;
  const users = yield* sql<{ login: string }>`SELECT login FROM users WHERE id = ${userId}`;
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
});

const revokeToken = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  tokenId: string,
) {
  const now = Date.now();
  const rows = yield* sql<{ id: string }>`UPDATE api_tokens SET revoked_at = ${now}
    WHERE id = ${tokenId} AND tenant_id = ${tenantId} AND revoked_at IS NULL RETURNING id`;
  return rows.length > 0;
});

const replaceRules = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  tenantId: string,
  rules: WriteRules,
) {
  const now = Date.now();
  yield* sql`DELETE FROM write_rules WHERE tenant_id = ${tenantId}`;
  for (const rule of rules) {
    yield* sql`INSERT INTO write_rules (tenant_id, repository, ref, created_at)
      VALUES (${tenantId}, ${rule.repository}, ${rule.ref}, ${now})`;
  }
});

export const storeTokenQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): TokenQueries => {
  const liveTokensOf = findLiveTokens(sql);
  const rulesOf = findRules(sql);
  return {
    tokens: (tenantId) => wrap(Effect.map(liveTokensOf(tenantId), (rows) => rows.map(tokenView))),
    createToken: (tenantId, userId, options) => wrap(createToken(sql, tenantId, userId, options)),
    revokeToken: (tenantId, tokenId) => wrap(revokeToken(sql, tenantId, tokenId)),
    rules: (tenantId) => wrap(Effect.map(rulesOf(tenantId), (rows) => rows.map(ruleView))),
    setRules: (tenantId, rules) => wrap(replaceRules(sql, tenantId, rules)),
  };
};
