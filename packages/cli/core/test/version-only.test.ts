import { NodeServices } from "@effect/platform-node";
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import { asksOnlyVersion, versionLine } from "../src/version-only.ts";

describe("--version before the CLI loads", () => {
  it("is taken only for exactly --version", () => {
    expect(asksOnlyVersion(["--version"])).toBe(true);
    expect(asksOnlyVersion([])).toBe(false);
    expect(asksOnlyVersion(["status", "--version"])).toBe(false);
    expect(asksOnlyVersion(["--version", "--json"])).toBe(false);
  });

  it.live("prints the line the CLI prints", () =>
    Effect.gen(function* () {
      const out: Array<string> = [];
      const console = {
        ...globalThis.console,
        log: (...args: Array<unknown>) => void out.push(stripVTControlCharacters(args.join(" "))),
      };
      const root = Command.make("warmbuild");
      yield* Command.runWith(root, { version: "9.8.7" })(["--version"]).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect(out).toEqual([versionLine("9.8.7")]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
