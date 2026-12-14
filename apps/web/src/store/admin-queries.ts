import { Effect, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { Store, StoreWrap } from "./store.ts";

type AdminQueries = Pick<Store["Service"], "autoApprove" | "setAutoApprove" | "audit" | "auditLog">;

const AuditRow = Schema.Struct({
  id: Schema.Number,
  at: Schema.Number,
  admin_id: Schema.String,
  admin_login: Schema.NullOr(Schema.String),
  action: Schema.String,
  tenant_id: Schema.NullOr(Schema.String),
  detail: Schema.String,
});
export type AuditEntryRow = typeof AuditRow.Type;

type AuditEntry = Parameters<Store["Service"]["audit"]>[0];

const isAutoApproveOn = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const rows = yield* sql<{ value: string }>`SELECT value FROM settings
    WHERE key = 'auto_approve'`;
  return rows[0]?.value === "1";
});

const setAutoApprove = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  on: boolean,
  adminId: string,
) {
  const value = on ? "1" : "0";
  const now = Date.now();
  yield* sql`INSERT INTO settings (key, value, updated_by, updated_at)
    VALUES ('auto_approve', ${value}, ${adminId}, ${now})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by,
      updated_at = excluded.updated_at`;
});

const insertAudit = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, entry: AuditEntry) {
  const now = Date.now();
  const detail = JSON.stringify(entry.detail ?? {});
  yield* sql`INSERT INTO admin_audit (at, admin_id, action, tenant_id, detail)
    VALUES (${now}, ${entry.adminId}, ${entry.action}, ${entry.tenantId}, ${detail})`;
});

const findAuditLog = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.Number,
    Result: AuditRow,
    execute: (limit) => sql`SELECT a.*, u.login AS admin_login FROM admin_audit a
      LEFT JOIN users u ON u.id = a.admin_id ORDER BY a.at DESC, a.id DESC LIMIT ${limit}`,
  });

export const storeAdminQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): AdminQueries => {
  const auditLogOf = findAuditLog(sql);
  return {
    autoApprove: wrap(isAutoApproveOn(sql)),
    setAutoApprove: (on, adminId) => wrap(setAutoApprove(sql, on, adminId)),
    audit: (entry) => wrap(insertAudit(sql, entry)),
    auditLog: (limit) => wrap(auditLogOf(limit)),
  };
};
