import { env } from "cloudflare:workers";
import { makeApp } from "./app.ts";
import type { Env } from "./env.ts";

const app = makeApp(env as unknown as Env);

export default {
  fetch: (request: Request, _env: unknown, ctx: ExecutionContext) => app.fetch(request, ctx),
};
