import { describe, expect, it } from "@effect/vitest";
import { Console, Effect, Option } from "effect";
import { runGc } from "../src/gc-command.ts";
import { capture, devHome } from "./dev-home.ts";
import { temp } from "./linked/repo-fixtures.ts";

const runOn = (dir: string, json: boolean) => {
  const home = devHome();
  const output = capture();
  const flags = { dir: Option.some(dir), maxSize: Option.some("1G"), json };
  const run = runGc(flags).pipe(
    Effect.provideService(Console.Console, output.console),
    Effect.provide(home.layer),
  );
  return Effect.as(run, output);
};

describe("warmbuild gc", () => {
  it.effect("prints only the summary as JSON with --json", () =>
    Effect.gen(function* () {
      const output = yield* runOn(temp(), true);
      expect(output.out).toHaveLength(1);
      const summary = JSON.parse(output.out[0]!);
      expect(summary.maxBytes).toBe(1024 ** 3);
      expect(summary.evictedFiles).toBe(0);
    }),
  );

  it.effect("prints a sweep line and the free disk space without --json", () =>
    Effect.gen(function* () {
      const output = yield* runOn(temp(), false);
      expect(output.out[0]).toMatch(/^warmbuild: /);
      expect(output.out.some((line) => line.startsWith("  disk: "))).toBe(true);
    }),
  );
});
