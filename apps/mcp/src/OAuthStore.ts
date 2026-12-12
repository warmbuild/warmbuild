// The part of the KV interface @cloudflare/workers-oauth-provider uses (get, put with an expiry,
// delete, list by prefix), kept in D1 (migrations/0006_mcp_oauth.sql). The stack's other state is in
// D1 already, and the deploy token needs no Workers KV permission. Expired rows read as missing and
// are deleted as new rows come in.

type Json = string | number | boolean | null | { readonly [k: string]: Json } | ReadonlyArray<Json>;

interface PutOptions {
  readonly expiration?: number;
  readonly expirationTtl?: number;
  readonly metadata?: Json;
}

interface ListOptions {
  readonly prefix?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

const MAX_LIST = 1000;
const nowSeconds = () => Math.floor(Date.now() / 1000);

export const d1OAuthStore = (db: D1Database) => {
  const get = async (
    key: string,
    options?: "text" | "json" | { readonly type?: "text" | "json" },
  ) => {
    const row = await db
      .prepare(
        "SELECT value FROM mcp_oauth WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)",
      )
      .bind(key, nowSeconds())
      .first<{ value: string }>();
    if (!row) return null;
    const type = typeof options === "string" ? options : options?.type;
    return type === "json" ? (JSON.parse(row.value) as unknown) : row.value;
  };

  const put = async (key: string, value: string, options: PutOptions = {}) => {
    const now = nowSeconds();
    const expiresAt =
      options.expiration ??
      (options.expirationTtl !== undefined ? now + options.expirationTtl : null);
    await db.batch([
      db
        .prepare("DELETE FROM mcp_oauth WHERE expires_at IS NOT NULL AND expires_at <= ?")
        .bind(now),
      db
        .prepare(
          "INSERT INTO mcp_oauth (key, value, metadata, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, metadata = excluded.metadata, expires_at = excluded.expires_at",
        )
        .bind(
          key,
          value,
          options.metadata === undefined ? null : JSON.stringify(options.metadata),
          expiresAt,
        ),
    ]);
  };

  const remove = async (key: string) => {
    await db.prepare("DELETE FROM mcp_oauth WHERE key = ?").bind(key).run();
  };

  // Keys in order; the cursor is the last key returned.
  const list = async (options: ListOptions = {}) => {
    const prefix = options.prefix ?? "";
    const limit = Math.max(1, Math.min(MAX_LIST, options.limit ?? MAX_LIST));
    const rows = await db
      .prepare(
        "SELECT key, metadata, expires_at FROM mcp_oauth WHERE substr(key, 1, ?) = ? AND key > ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT ?",
      )
      .bind(prefix.length, prefix, options.cursor ?? "", nowSeconds(), limit + 1)
      .all<{ key: string; metadata: string | null; expires_at: number | null }>();
    const page = rows.results.slice(0, limit);
    const complete = rows.results.length <= limit;
    return {
      keys: page.map((r) => ({
        name: r.key,
        ...(r.expires_at === null ? {} : { expiration: r.expires_at }),
        ...(r.metadata === null ? {} : { metadata: JSON.parse(r.metadata) as unknown }),
      })),
      list_complete: complete,
      ...(complete ? {} : { cursor: page[page.length - 1]!.key }),
      cacheStatus: null,
    };
  };

  return { get, put, delete: remove, list } as unknown as KVNamespace;
};
