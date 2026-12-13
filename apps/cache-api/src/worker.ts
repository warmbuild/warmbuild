import { env } from "cloudflare:workers";
import { ConfigProvider, Layer, ManagedRuntime } from "effect";
import { appLayer, makeFetch } from "./app.ts";
import { bindingsLayer } from "./bindings.ts";

const runtime = ManagedRuntime.make(
  appLayer().pipe(
    Layer.provide(bindingsLayer(env)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
  ),
);
const handle = makeFetch(runtime);

export default {
  fetch: (request: Request, _env: unknown, ctx: ExecutionContext) => handle(request, ctx),
};
