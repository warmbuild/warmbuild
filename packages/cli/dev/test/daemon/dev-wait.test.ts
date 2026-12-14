import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { EXIT_ERROR } from "@warmbuild/core/process/exit-codes";
import { devWait } from "../../src/daemon/wait.ts";
import { capture, devHome } from "../dev-home.ts";

describe("warmbuild wait", () => {
  it.effect("says the cache is off when no daemon runs and no LaunchAgent is installed", () =>
    Effect.gen(function* () {
      const home = devHome();
      const output = capture();
      const code = yield* devWait(1000).pipe(
        Effect.provideService(Console.Console, output.console),
        Effect.provide(home.layer),
      );
      expect(code).toBe(EXIT_ERROR);
      expect(output.err).toEqual(["warmbuild: the cache is off (warmbuild start turns it on)"]);
    }),
  );
});
