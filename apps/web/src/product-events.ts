import {
  markMilestone,
  type Milestone,
  type ProductEvent,
  recordEvent,
} from "@warmbuild/backend/events";
import { Context, Effect, Layer, Option } from "effect";
import { DatabaseBinding, EventsBinding } from "./bindings.ts";

export class ProductEvents extends Context.Service<
  ProductEvents,
  {
    readonly record: (event: ProductEvent) => Effect.Effect<void>;
    // True when this call reached the milestone first; a failed write counts as not reached.
    readonly milestone: (
      tenantId: string,
      name: Milestone,
      detail: string,
    ) => Effect.Effect<boolean>;
  }
>()("warmbuild/ProductEvents") {
  static readonly layer = Layer.effect(
    ProductEvents,
    Effect.gen(function* () {
      const db = yield* DatabaseBinding;
      const dataset = Option.getOrUndefined(yield* EventsBinding);
      return {
        record: (event) => Effect.sync(() => recordEvent(dataset, event)),
        milestone: (tenantId, name, detail) =>
          Effect.tryPromise(() => markMilestone(db, dataset, tenantId, name, detail)).pipe(
            Effect.orElseSucceed(() => false),
          ),
      };
    }),
  );
}
