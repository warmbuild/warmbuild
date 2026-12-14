import { D1Client } from "@effect/sql-d1";
import type { StoredCiReport } from "@warmbuild/api";
import { env } from "cloudflare:workers";
import { ConfigProvider, Effect, Layer } from "effect";
import { AppServices } from "../src/services.ts";
import { mcpResponse } from "../src/session.ts";
import type { McpUser } from "../src/user.ts";

// The vitest config's Miniflare bindings, as worker.ts reads them.
export const testEnv = env as unknown as {
  readonly DB: D1Database;
  readonly SESSION_SECRET: string;
};

export const TestServices = AppServices.pipe(
  Layer.provideMerge(D1Client.layer({ db: testEnv.DB }).pipe(Layer.orDie)),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
);

// The MCP route behind the OAuth provider, for a user whose token it validated.
export const handleMcp = (request: Request, user: McpUser) =>
  Effect.runPromise(mcpResponse(request, user).pipe(Effect.provide(TestServices)));

export const MCP_URL = "https://mcp.test/mcp";

export const bob: McpUser = { userId: "11", login: "bob", isAdmin: false };
export const eve: McpUser = { userId: "12", login: "eve", isAdmin: false };
export const admin: McpUser = { userId: "1", login: "boss", isAdmin: true };

export const seed = async (rows: ReadonlyArray<StoredCiReport>) => {
  const db = testEnv.DB;
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM ci_reports"),
    db.prepare("DELETE FROM repo_access"),
    db.prepare("DELETE FROM access_blocks"),
    db.prepare("DELETE FROM memberships"),
    db.prepare("DELETE FROM tenants"),
    db.prepare("DELETE FROM users"),
    ...[bob, eve, admin].map((u) =>
      db
        .prepare("INSERT INTO users (id, login, created_at, last_login_at) VALUES (?, ?, ?, ?)")
        .bind(u.userId, u.login, now, now),
    ),
    db
      .prepare(
        "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) " +
          "VALUES ('500', 'acme', 'Organization', 'approved', ?, ?)",
      )
      .bind(now, now),
    db
      .prepare(
        "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) " +
          "VALUES ('600', 'evil', 'Organization', 'approved', ?, ?)",
      )
      .bind(now, now),
    db
      .prepare(
        "INSERT INTO memberships (user_id, tenant_id, role, created_at) " +
          "VALUES ('11', '500', 'member', ?)",
      )
      .bind(now),
    db
      .prepare(
        "INSERT INTO memberships (user_id, tenant_id, role, created_at) " +
          "VALUES ('12', '600', 'admin', ?)",
      )
      .bind(now),
    ...rows.map((r) =>
      db
        .prepare(
          "INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, " +
            "started_at, wall_ms, data, created_at) " +
            "VALUES ('500', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          r.repository,
          r.report.job.ref,
          `${r.repository}/${r.report.job.runId}/1`,
          r.report.job.job,
          r.report.job.sha,
          r.report.job.event,
          r.report.job.pr,
          r.report.startedAt,
          r.report.finishedAt - r.report.startedAt,
          JSON.stringify(r.report),
          r.createdAt,
        ),
    ),
  ]);
  // The store numbers rows itself; tests name jobs by the ids it gave.
  const ids = await db
    .prepare("SELECT id, created_at FROM ci_reports ORDER BY created_at DESC")
    .all<{ id: number; created_at: number }>();
  return ids.results.map((r) => r.id);
};

export const rpcHeaders = (extra: Record<string, string> = {}) => ({
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  ...extra,
});

export const readRpc = async (response: Response) => {
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((l) => l.startsWith("data: "))
        .map((l) => JSON.parse(l.slice(6)))
        .find((m) => "id" in m)
    : JSON.parse(text);
  return json as { id: unknown; result?: any; error?: { code: number; message: string } };
};
