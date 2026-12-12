import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import { findCars } from "../src/catalogs.ts";
import { Xcrun } from "../src/xcrun.ts";

describe("the xcrun budget", () => {
  it.effect("gives each call what is left, and skips calls once it is used up", () =>
    Effect.gen(function* () {
      const timeouts: Array<number> = [];
      const layer = Xcrun.layerWith(
        (args, timeout) =>
          Effect.gen(function* () {
            timeouts.push(Duration.toMillis(timeout));
            // Each call takes 40 s of the job.
            yield* TestClock.adjust("40 seconds");
            return args.join(" ");
          }),
        Duration.seconds(90),
      );
      yield* Effect.gen(function* () {
        const xcrun = yield* Xcrun;
        expect(yield* xcrun.run(["one"])).toBe("one");
        expect(yield* xcrun.run(["two"])).toBe("two");
        expect(yield* xcrun.budgetUsedUp).toBe(false);
        // 10 s left: the call gets them, finishes late, and the budget is used up.
        expect(yield* xcrun.run(["three"])).toBe("three");
        expect(yield* xcrun.run(["four"])).toBeUndefined();
        expect(yield* xcrun.budgetUsedUp).toBe(true);
      }).pipe(Effect.provide(layer));
      expect(timeouts).toEqual([90_000, 50_000, 10_000]);
    }),
  );

  it.effect("counts a call that fails when the budget ran out as cut short", () =>
    Effect.gen(function* () {
      const layer = Xcrun.layerWith(
        () => TestClock.adjust("2 seconds").pipe(Effect.as(undefined)),
        Duration.seconds(1),
      );
      const usedUp = yield* Effect.gen(function* () {
        const xcrun = yield* Xcrun;
        yield* xcrun.run(["slow"]);
        return yield* xcrun.budgetUsedUp;
      }).pipe(Effect.provide(layer));
      expect(usedUp).toBe(true);
    }),
  );
});

describe("compiled asset catalogs", () => {
  it.effect("takes the biggest Assets.car per product, apps and extensions", () =>
    Effect.gen(function* () {
      const products = mkdtempSync(join(tmpdir(), "wb-cars-"));
      const car = (bundle: string, bytes: number) => {
        mkdirSync(join(products, bundle), { recursive: true });
        writeFileSync(join(products, bundle, "Assets.car"), Buffer.alloc(bytes));
      };
      car("Debug-iphonesimulator/App.app", 100);
      car("Release-iphoneos/App.app", 300);
      car("Debug-iphonesimulator/App.app/PlugIns/Widget.appex", 50);
      mkdirSync(join(products, "Debug-iphonesimulator/Empty.app"), { recursive: true });
      const cars = yield* findCars([products]).pipe(Effect.provide(NodeServices.layer));
      expect([...cars].sort((a, b) => a.product.localeCompare(b.product))).toEqual([
        { product: "App.app", bytes: 300 },
        { product: "Widget.appex", bytes: 50 },
      ]);
    }),
  );
});
