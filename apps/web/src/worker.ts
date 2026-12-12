import { env } from "cloudflare:workers";
import { ConfigProvider, Effect, Layer, ManagedRuntime } from "effect";
import { makeAppLayer, WebHandler } from "./app.ts";
import { bindingsLayer } from "./bindings.ts";
import { sweep } from "./sweep.ts";

const runtime = ManagedRuntime.make(
  makeAppLayer().pipe(
    Layer.provide(bindingsLayer(env)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
  ),
);

// Built at module scope: a fiber started inside `fetch` would keep that request's async context.
const handler = runtime.runPromise(Effect.service(WebHandler));

export default {
  fetch: (request: Request) => handler.then((handle) => handle(request)),
  scheduled: (_controller: ScheduledController, _env: unknown, ctx: ExecutionContext) => {
    ctx.waitUntil(runtime.runPromise(sweep.pipe(Effect.tapCause(Effect.logError))));
  },
};
