import { Clock, Context, Duration, Effect, Layer, Ref } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { runCommand } from "@warmbuild/core/process/run-command";

export type XcrunTool = (
  args: ReadonlyArray<string>,
  timeout: Duration.Duration,
) => Effect.Effect<string | undefined>;

export interface XcrunShape {
  readonly run: (args: ReadonlyArray<string>) => Effect.Effect<string | undefined>;
  readonly budgetUsedUp: Effect.Effect<boolean>;
  readonly budget: Duration.Duration;
}

export const DEFAULT_XCRUN_BUDGET = Duration.seconds(90);

const xcrunTool = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const tool: XcrunTool = (args, timeout) =>
    runCommand("xcrun", args, { timeout }).pipe(
      Effect.map((result) => (result.exitCode === 0 ? result.stdout : undefined)),
      Effect.orElseSucceed(() => undefined),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  return tool;
});

const runWithin = (tool: XcrunTool, deadline: number, usedUp: Ref.Ref<boolean>) =>
  Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
    const startedAt = yield* Clock.currentTimeMillis;
    const left = deadline - startedAt;
    if (left <= 0) {
      yield* Ref.set(usedUp, true);
      return undefined;
    }
    const output = yield* tool(args, Duration.millis(left));
    const finishedAt = yield* Clock.currentTimeMillis;
    if (output === undefined && finishedAt >= deadline) yield* Ref.set(usedUp, true);
    return output;
  });

const makeBudgeted = Effect.fnUntraced(function* (tool: XcrunTool, budget: Duration.Duration) {
  const now = yield* Clock.currentTimeMillis;
  const deadline = now + Duration.toMillis(budget);
  const usedUp = yield* Ref.make(false);
  const run = runWithin(tool, deadline, usedUp);
  const shape: XcrunShape = { run, budgetUsedUp: Ref.get(usedUp), budget };
  return shape;
});

const makeReal = Effect.fnUntraced(function* (budget: Duration.Duration) {
  const tool = yield* xcrunTool;
  return yield* makeBudgeted(tool, budget);
});

export class Xcrun extends Context.Service<Xcrun, XcrunShape>()("warmbuild/Xcrun") {
  // The real xcrun; the budget starts when the layer is built.
  static readonly layer = (budget: Duration.Duration) => Layer.effect(Xcrun, makeReal(budget));

  static readonly layerWith = (tool: XcrunTool, budget: Duration.Duration = DEFAULT_XCRUN_BUDGET) =>
    Layer.effect(Xcrun, makeBudgeted(tool, budget));
}
