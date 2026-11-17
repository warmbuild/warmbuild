import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

// Runs an effect on node's platform services from code that is not an effect yet. Each call site
// goes away as its module moves to Effect.
export const runOnNode = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));
