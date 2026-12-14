import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

// The KV storage @cloudflare/workers-oauth-provider uses, in D1 so the deploy token needs no
// Workers KV permission. kv-namespace.ts hands it to the provider.

export type ValueType = "text" | "json";

export interface PutOptions {
  readonly expiration?: number | undefined;
  readonly expirationTtl?: number | undefined;
  readonly metadata?: unknown;
}

export interface ListOptions {
  readonly prefix?: string | null | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | null | undefined;
}

interface ListedKey {
  readonly name: string;
  readonly expiration?: number;
  readonly metadata?: unknown;
}

interface ListResult {
  readonly keys: ReadonlyArray<ListedKey>;
  readonly list_complete: boolean;
  readonly cursor?: string;
  readonly cacheStatus: null;
}

interface ListedRow {
  readonly key: string;
  readonly metadata: string | null;
  readonly expires_at: number | null;
}

// Workers KV's own cap on keys per list call, which the provider expects.
const MAX_LIST = 1000;
const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const nowSeconds = Effect.sync(() => Math.floor(Date.now() / 1000));

const expiresAt = (options: PutOptions, now: number) =>
  options.expiration ?? (options.expirationTtl !== undefined ? now + options.expirationTtl : null);

const pageLimit = (options: ListOptions) =>
  Math.max(1, Math.min(MAX_LIST, options.limit ?? MAX_LIST));

const listedKey = (row: ListedRow) =>
  Effect.gen(function* () {
    const metadata = row.metadata === null ? undefined : yield* parseJson(row.metadata);
    return {
      name: row.key,
      ...(row.expires_at === null ? {} : { expiration: row.expires_at }),
      ...(row.metadata === null ? {} : { metadata }),
    };
  });

const listResult = (rows: ReadonlyArray<ListedRow>, limit: number) =>
  Effect.gen(function* () {
    const page = rows.slice(0, limit);
    const complete = rows.length <= limit;
    return {
      keys: yield* Effect.forEach(page, listedKey),
      list_complete: complete,
      ...(complete ? {} : { cursor: page[page.length - 1]!.key }),
      cacheStatus: null,
    };
  });

export class OAuthStore extends Context.Service<
  OAuthStore,
  {
    readonly get: (key: string, type: ValueType) => Effect.Effect<unknown>;
    readonly put: (key: string, value: string, options: PutOptions) => Effect.Effect<void>;
    readonly remove: (key: string) => Effect.Effect<void>;
    readonly list: (options: ListOptions) => Effect.Effect<ListResult>;
  }
>()("warmbuild/mcp/OAuthStore") {
  static readonly layer = Layer.effect(
    OAuthStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Each method dies on a SQL error: the provider calls them through the KV interface, which
      // has no error channel.

      const get = (key: string, type: ValueType) =>
        Effect.gen(function* () {
          const now = yield* nowSeconds;
          const rows = yield* sql<{ value: string }>`
            SELECT value FROM mcp_oauth
            WHERE key = ${key} AND (expires_at IS NULL OR expires_at > ${now})`;
          const row = rows[0];
          if (!row) return null;
          return type === "json" ? yield* parseJson(row.value) : row.value;
        }).pipe(Effect.orDie);

      // D1 has no expiry of its own, so every write sweeps the rows that have expired.
      const purgeExpired = (now: number) =>
        sql`DELETE FROM mcp_oauth WHERE expires_at IS NOT NULL AND expires_at <= ${now}`;

      const put = (key: string, value: string, options: PutOptions) =>
        Effect.gen(function* () {
          const now = yield* nowSeconds;
          const metadata = options.metadata === undefined ? null : JSON.stringify(options.metadata);
          yield* purgeExpired(now);
          yield* sql`
            INSERT INTO mcp_oauth (key, value, metadata, expires_at)
            VALUES (${key}, ${value}, ${metadata}, ${expiresAt(options, now)})
            ON CONFLICT (key) DO UPDATE SET value = excluded.value,
              metadata = excluded.metadata, expires_at = excluded.expires_at`;
        }).pipe(Effect.orDie);

      const remove = (key: string) =>
        sql`DELETE FROM mcp_oauth WHERE key = ${key}`.pipe(Effect.asVoid, Effect.orDie);

      const list = (options: ListOptions) =>
        Effect.gen(function* () {
          const now = yield* nowSeconds;
          const prefix = options.prefix ?? "";
          const limit = pageLimit(options);
          const rows = yield* sql<ListedRow>`
            SELECT key, metadata, expires_at FROM mcp_oauth
            WHERE substr(key, 1, ${prefix.length}) = ${prefix} AND key > ${options.cursor ?? ""}
              AND (expires_at IS NULL OR expires_at > ${now})
            ORDER BY key LIMIT ${limit + 1}`;
          return yield* listResult(rows, limit);
        }).pipe(Effect.orDie);

      return { get, put, remove, list };
    }),
  );
}
