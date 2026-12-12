import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

export const root = fileURLToPath(new URL("../../..", import.meta.url));
export const cli = join(root, "cli/bin/dist/warmbuild.mjs");
export const writerToken = "wbt_e2e_writer";
export const readerToken = "wbt_e2e_reader";

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

const bundleWorker = async () => {
  const bundle = await build({
    entryPoints: [join(root, "apps/cache-api/src/worker.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2023",
    external: ["cloudflare:*", "node:*"],
    conditions: ["workerd", "worker", "import"],
    mainFields: ["module", "main"],
    write: false,
  });
  return bundle.outputFiles[0]!.text;
};

const migrationStatements = (sql: string) =>
  sql
    .split(/;\s*$/m)
    .map((s) => s.replace(/--.*$/gm, "").trim())
    .filter(Boolean);

type Database = Awaited<ReturnType<Miniflare["getD1Database"]>>;

const applyMigrations = async (db: Database) => {
  const migrations = join(root, "migrations");
  for (const file of readdirSync(migrations).sort()) {
    const sql = readFileSync(join(migrations, file), "utf8");
    for (const statement of migrationStatements(sql)) {
      await db.prepare(statement).run();
    }
  }
};

const seedAccount = async (db: Database) => {
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) VALUES ('77', 'acme', 'Organization', 'approved', ?, ?)",
    )
    .bind(now, now)
    .run();
  await db
    .prepare("INSERT INTO users (id, login, created_at, last_login_at) VALUES ('1', 'alice', ?, ?)")
    .bind(now, now)
    .run();
  for (const [token, write] of [
    [writerToken, 1],
    [readerToken, 0],
  ] as const) {
    await db
      .prepare(
        "INSERT INTO api_tokens (id, tenant_id, user_id, name, hash, can_write, created_at) VALUES (?, '77', '1', ?, ?, ?, ?)",
      )
      .bind(token, token, sha(token), write, now)
      .run();
  }
};

export const startCacheWorker = async () => {
  const mf = new Miniflare({
    modules: true,
    script: await bundleWorker(),
    compatibilityDate: "2026-07-01",
    compatibilityFlags: ["nodejs_compat"],
    r2Buckets: ["STORE_ENAM"],
    d1Databases: ["DB"],
    bindings: { STAGE: "e2e", SESSION_SECRET: "e2e-session-secret-0123456789abcdef" },
    port: 0,
    host: "127.0.0.1",
  });
  const url = (await mf.ready).toString().replace(/\/$/, "");
  const db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedAccount(db);
  return { mf, url };
};
