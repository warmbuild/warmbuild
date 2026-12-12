import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { runEnvironment } from "../../src/process/run-environment.ts";
import {
  commandOutput,
  outputIfSucceeds,
  runCommand,
  runInTerminal,
} from "../../src/process/run-command.ts";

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

describe("the environment `warmbuild run` builds in", () => {
  it("drops the shell's XCODE_XCCONFIG_FILE, which would outrank run's settings, and says so", () => {
    const environment = runEnvironment("/Users/me/.warmbuild/warmbuild.xcconfig");
    expect(environment.env).toEqual({ XCODE_XCCONFIG_FILE: undefined });
    expect(environment.note).toBe(
      "building without this shell's XCODE_XCCONFIG_FILE " +
        "(/Users/me/.warmbuild/warmbuild.xcconfig): it would win over run's own cache settings",
    );
  });

  it("changes nothing in a shell without it", () => {
    expect(runEnvironment(undefined)).toEqual({ env: {}, note: undefined });
    expect(runEnvironment("")).toEqual({ env: {}, note: undefined });
  });

  it.live("starts the build without the variable", () =>
    Effect.gen(function* () {
      const before = process.env.XCODE_XCCONFIG_FILE;
      process.env.XCODE_XCCONFIG_FILE = "/Users/me/.warmbuild/warmbuild.xcconfig";
      const isUnset = ["-c", 'test -z "${XCODE_XCCONFIG_FILE+set}"'];
      const restore = Effect.sync(() => {
        if (before === undefined) delete process.env.XCODE_XCCONFIG_FILE;
        else process.env.XCODE_XCCONFIG_FILE = before;
      });
      const run = Effect.gen(function* () {
        expect(yield* runInTerminal("sh", isUnset)).toBe(1);
        const { env } = runEnvironment(process.env.XCODE_XCCONFIG_FILE);
        expect(yield* runInTerminal("sh", isUnset, env)).toBe(0);
      });
      yield* run.pipe(Effect.ensuring(restore));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
