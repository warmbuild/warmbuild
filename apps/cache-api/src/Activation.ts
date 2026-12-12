import { markMilestone, type Milestone } from "@warmbuild/backend/Events";
import { Context, Effect, Layer, Option } from "effect";
import { ExecutionCtx, WorkerEnv } from "./env.ts";

// A tenant's firsts (first CI session, write, hit, warm pull-request build). Each isolate asks D1
// at most once per tenant and milestone, after the response, so the hot path pays a Set lookup.
export class Activation extends Context.Service<
  Activation,
  { readonly mark: (tenantId: string, name: Milestone) => Effect.Effect<void> }
>()("warmbuild/Activation") {
  static readonly layer = Layer.effect(
    Activation,
    Effect.gen(function* () {
      const env = yield* WorkerEnv;
      const seen = new Set<string>();
      return {
        mark: (tenantId, name) =>
          Effect.gen(function* () {
            const key = `${tenantId}:${name}`;
            if (seen.has(key)) return;
            seen.add(key);
            const write = markMilestone(env.DB, env.EVENTS, tenantId, name).catch(
              () => void seen.delete(key),
            );
            const ctx = yield* Effect.serviceOption(ExecutionCtx);
            if (Option.isSome(ctx)) ctx.value.waitUntil(write);
          }),
      };
    }),
  );
}
