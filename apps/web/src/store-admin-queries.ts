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

export const storeAdminQueries = (sql: SqlClient.SqlClient, wrap: StoreWrap): AdminQueries => ({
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
});
