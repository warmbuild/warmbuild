import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
await env.DB.prepare("UPDATE settings SET value = '0' WHERE key = 'auto_approve'").run();
