import { writeFileSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { programHash } from "../src/program-install.ts";
import { writeReady } from "../src/daemon/state.ts";
import { writeXcconfig } from "../src/dev-xcconfig.ts";
import { devWait } from "../src/daemon/wait.ts";
import { devStop } from "../src/dev-stop.ts";
import {
  EXIT_ERROR,
  EXIT_OK,
  EXIT_TIMEOUT,
  EXIT_USAGE,
  helpExitCode,
  isShowHelp,
} from "@warmbuild/core/process/exit-codes";
import { quietly } from "@warmbuild/core/terminal/quiet";
import { capture, devHome } from "./dev-home.ts";

describe("wait", () => {
  it.live("exits 1 at once when the cache is off", () =>
    Effect.gen(function* () {
      const { err, console } = capture();
      const code = yield* devWait(60_000).pipe(Effect.provideService(Console.Console, console));
      expect(code).toBe(EXIT_ERROR);
      expect(err.join("\n")).toContain("the cache is off");
    }).pipe(Effect.provide(devHome().layer)),
  );

  it.live("exits 0 once the daemon is ready", () => {
    const { paths, layer } = devHome();
    return Effect.gen(function* () {
      writeFileSync(paths.pid, String(process.pid));
      yield* writeXcconfig(paths, true);
      yield* writeReady(paths, { pid: process.pid, bundle: yield* programHash(paths) });
      const { out, console } = capture();
      const code = yield* devWait(5_000, { pollMs: 20, answers: () => Effect.succeed(true) }).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect(code).toBe(EXIT_OK);
      expect(out).toEqual(["Warmbuild: on (read-only)"]);
    }).pipe(Effect.provide(layer));
  });

  it.live("exits 124 when the daemon runs but is not ready in time", () => {
    const { paths, layer } = devHome();
    return Effect.gen(function* () {
      writeFileSync(paths.pid, String(process.pid));
      const { err, console } = capture();
      const code = yield* devWait(200, { pollMs: 20, answers: () => Effect.succeed(true) }).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect(code).toBe(EXIT_TIMEOUT);
      expect(err.join("\n")).toContain("not ready after 0 s");
    }).pipe(Effect.provide(layer));
  });
});

describe("--quiet", () => {
  it.live("drops what a step prints", () =>
    Effect.gen(function* () {
      const { out, err, console } = capture();
      yield* quietly(Effect.all([Console.log("detail"), Console.error("more")])).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect([...out, ...err]).toEqual([]);
    }),
  );

  it.live("stop prints one line", () =>
    Effect.gen(function* () {
      const { out, console } = capture();
      yield* devStop({ quiet: true }).pipe(Effect.provideService(Console.Console, console));
      expect(out).toEqual(["Warmbuild: off"]);
    }).pipe(Effect.provide(devHome().layer)),
  );
});

describe("exit codes", () => {
  const command = Command.make("probe", { verbose: Flag.Boolean("verbose") }, () => Effect.void);
  const exitCodeFor = (args: ReadonlyArray<string>) =>
    Command.runWith(command, { version: "0", renderErrors: false })(args).pipe(
      Effect.as(EXIT_OK),
      Effect.catchIf(isShowHelp, (help) => Effect.succeed(helpExitCode(help))),
      quietly,
    );

  it.live("are 2 for a wrong command line and 0 for --help", () =>
    Effect.gen(function* () {
      expect(yield* exitCodeFor(["--bogus"])).toBe(EXIT_USAGE);
      expect(yield* exitCodeFor(["--help"])).toBe(EXIT_OK);
      expect(yield* exitCodeFor(["--verbose"])).toBe(EXIT_OK);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
