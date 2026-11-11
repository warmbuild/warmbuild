import { env } from "cloudflare:workers";
import { makeApp } from "./App.ts";
import type { Env } from "./env.ts";

const app = makeApp(env as unknown as Env);

export default {
  fetch: (request: Request) => app.fetch(request),
  scheduled: (_event: ScheduledController, _env: unknown, ctx: ExecutionContext) => {
    ctx.waitUntil(app.sweep().then((r) => r && console.log(`quota sweep: ${JSON.stringify(r)}`)));
  },
};
