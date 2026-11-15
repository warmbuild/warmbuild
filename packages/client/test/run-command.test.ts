import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { commandOutput, outputIfSucceeds, runCommand } from "../src/run-command.ts";

describe("running commands", () => {
  it.live("returns the exit code and output, and stdin when given", () =>
    Effect.gen(function* () {
      const result = yield* runCommand("sh", ["-c", "cat; echo err >&2; exit 3"], {
        input: "from stdin",
        stderr: "capture",
      });
      expect(result).toEqual({ exitCode: 3, stdout: "from stdin", stderr: "err\n" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("fails with Exited, naming the command and its first stderr line", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        commandOutput("sh", ["-c", "echo no such ref >&2; exit 128"], { stderr: "capture" }),
      );
      expect(error).toMatchObject({ _tag: "CommandError", reason: "Exited", exitCode: 128 });
      expect(error.message).toBe("sh -c echo no such ref >&2; exit 128: exited 128: no such ref");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("fails with NotStarted for a program that does not exist", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(runCommand("/nonexistent/warmbuild-test", []));
      expect(error.reason).toBe("NotStarted");
      expect(yield* outputIfSucceeds("/nonexistent/warmbuild-test", [])).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("kills a command that outlives its timeout", () =>
    Effect.gen(function* () {
      const startedAt = Date.now();
      const error = yield* Effect.flip(runCommand("sleep", ["30"], { timeout: "200 millis" }));
      expect(error.reason).toBe("TimedOut");
      expect(Date.now() - startedAt).toBeLessThan(10_000);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
