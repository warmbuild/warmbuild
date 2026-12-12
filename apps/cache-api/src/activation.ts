import { markMilestone, type Milestone } from "@warmbuild/backend/events";
import { Context, Effect, Layer, Option } from "effect";
import { Database, EventsDataset } from "./bindings.ts";
import { ExecutionCtx } from "./execution-context.ts";

export class Activation extends Context.Service<
  Activation,
  { readonly mark: (tenantId: string, name: Milestone) => Effect.Effect<void> }
>()("warmbuild/Activation") {
  static readonly layer = Layer.effect(
    Activation,
    Effect.gen(function* () {
      const db = yield* Database;
      const events = Option.getOrUndefined(yield* EventsDataset);
      const seen = new Set<string>();
      return {
        mark: (tenantId, name) =>
          Effect.gen(function* () {
            const key = `${tenantId}:${name}`;
            if (seen.has(key)) return;
            seen.add(key);
            const write = markMilestone(db, events, tenantId, name).catch(
              () => void seen.delete(key),
            );
            const ctx = yield* Effect.serviceOption(ExecutionCtx);
            if (Option.isSome(ctx)) ctx.value.waitUntil(write);
          }),
      };
    }),
  );
}
