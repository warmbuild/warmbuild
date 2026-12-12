import { Clock, Context, Duration, Effect, Layer, Ref } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { runCommand } from "@warmbuild/core/run-command";

// The xcrun tools a CI report runs (xcresulttool, atos, dsymutil, xcodebuild -version) share one
// time budget, so the report does not make the job much longer. On a fresh runner the first xcrun
// tool can wait minutes for the CPU (a Simulator still booting); whatever does not fit is then
// skipped, and `budgetUsedUp` says so for the report's problems.

// Runs one tool with at most `timeout`: its stdout when it exits 0 in time, else undefined.
export type XcrunTool = (
  args: ReadonlyArray<string>,
  timeout: Duration.Duration,
) => Effect.Effect<string | undefined>;

export interface XcrunShape {
  readonly run: (args: ReadonlyArray<string>) => Effect.Effect<string | undefined>;
  // True once a call found the budget used up, or used up the rest of it.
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

const makeBudgeted = (tool: XcrunTool, budget: Duration.Duration) =>
  Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(budget);
    const usedUp = yield* Ref.make(false);
    const run = (args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const left = deadline - (yield* Clock.currentTimeMillis);
        if (left <= 0) {
          yield* Ref.set(usedUp, true);
          return undefined;
        }
        const output = yield* tool(args, Duration.millis(left));
        const now = yield* Clock.currentTimeMillis;
        if (output === undefined && now >= deadline) yield* Ref.set(usedUp, true);
        return output;
      });
    const shape: XcrunShape = { run, budgetUsedUp: Ref.get(usedUp), budget };
    return shape;
  });

export class Xcrun extends Context.Service<Xcrun, XcrunShape>()("warmbuild/Xcrun") {
  // The real xcrun; the budget starts when the layer is built.
  static readonly layer = (budget: Duration.Duration) =>
    Layer.effect(
      Xcrun,
      Effect.flatMap(xcrunTool, (tool) => makeBudgeted(tool, budget)),
    );

  // Another tool under the same budget rules: a stand-in, for tests.
  static readonly layerWith = (tool: XcrunTool, budget: Duration.Duration = DEFAULT_XCRUN_BUDGET) =>
    Layer.effect(Xcrun, makeBudgeted(tool, budget));
}
