import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

const bindings = env as unknown as {
  DB: D1Database;
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
await applyD1Migrations(bindings.DB, bindings.TEST_MIGRATIONS);
// Tests start with the admin approving accounts by hand; invites.test.ts turns auto-approve on.
await bindings.DB.prepare("UPDATE settings SET value = '0' WHERE key = 'auto_approve'").run();
