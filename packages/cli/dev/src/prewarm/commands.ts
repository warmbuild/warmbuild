import { resolve } from "node:path";
import { Clock, Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { realPathIfPresent } from "@warmbuild/core/files";
import { home } from "@warmbuild/core/environment-variables";
import { EXIT_ERROR, EXIT_USAGE } from "@warmbuild/core/process/exit-codes";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { setExitCode } from "@warmbuild/core/process/signals";
import { Output, printLines } from "@warmbuild/core/terminal/output";
import { currentDevPaths, type DevPaths } from "../dev.ts";
import { gitCheckout } from "../linked/repos.ts";
import { prewarmLines } from "./lines.ts";
import { forgetProject } from "./registry.ts";
import { addProject } from "./add.ts";
import { runPrewarms } from "./manual-run.ts";
import { prewarmStatus } from "./status.ts";

const checkoutArgument = Argument.String("checkout").pipe(
  Argument.withDescription("The checkout (default: the one in the current directory)"),
  Argument.optional,
);

const checkoutOf = (given: Option.Option<string>) =>
  Effect.gen(function* () {
    const dir = resolve(Option.getOrElse(given, () => process.cwd()));
    const checkout = yield* gitCheckout(dir);
    if (checkout) return checkout;
    return (yield* realPathIfPresent(dir)) ?? dir;
  });

const refFlag = Flag.String("ref").pipe(
  Flag.withDescription(
    "The ref to follow: prewarm when it moved since the last successful prewarm (default: " +
      "the remote's default branch, e.g. origin/main)",
  ),
  Flag.optional,
);

const commandArgument = Argument.String("command").pipe(
  Argument.withDescription("The build that fills the cache, after --"),
  Argument.variadic(),
);

const addCommand = Command.make("add", { ref: refFlag, command: commandArgument }, (flags) =>
  Effect.gen(function* () {
    if (flags.command.length === 0) {
      yield* Console.error("usage: warmbuild prewarm add [--ref origin/main] -- <command…>");
      return yield* setExitCode(EXIT_USAGE);
    }
    const paths = yield* currentDevPaths;
    yield* addProject(paths, {
      dir: process.cwd(),
      ref: Option.getOrUndefined(flags.ref),
      command: flags.command,
    });
  }).pipe(Effect.catch((error) => reportFailure(error.message))),
).pipe(
  Command.withDescription(
    "Register this checkout's prewarm: the daemon runs <command> in it early each morning when " +
      "the Mac is idle and --ref moved, so the first build of the day is warm",
  ),
);

const removeCommand = Command.make("remove", { checkout: checkoutArgument }, (flags) =>
  Effect.gen(function* () {
    const paths = yield* currentDevPaths;
    const checkout = yield* checkoutOf(flags.checkout);
    const removed = yield* forgetProject(paths, checkout);
    if (removed) {
      yield* Console.log(`warmbuild: ${checkout} is no longer prewarmed`);
      return;
    }
    yield* reportFailure(`${checkout} has no prewarm (warmbuild prewarm list)`);
  }),
).pipe(Command.withDescription("Stop prewarming a checkout"));

const json = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON"));

const printStatus = (paths: DevPaths) =>
  Effect.gen(function* () {
    const status = yield* prewarmStatus(paths);
    if (!status) {
      yield* Console.log("warmbuild: nothing to prewarm (warmbuild prewarm add -- <command…>)");
      return;
    }
    const { style } = yield* Output;
    const now = yield* Clock.currentTimeMillis;
    const homeDirectory = (yield* home) ?? "";
    yield* printLines(prewarmLines(status, { now, home: homeDirectory, style }));
  });

const listCommand = Command.make("list", { json }, (flags) =>
  Effect.gen(function* () {
    const paths = yield* currentDevPaths;
    if (!flags.json) return yield* printStatus(paths);
    const status = yield* prewarmStatus(paths);
    yield* Console.log(JSON.stringify(status, null, 2));
  }),
).pipe(Command.withDescription("The registered prewarms, the window and each one's last result"));

const forceFlag = Flag.Boolean("force").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Also when the ref has not moved and while another xcodebuild runs"),
);

const runCommand = Command.make("run", { force: forceFlag, checkout: checkoutArgument }, (flags) =>
  Effect.gen(function* () {
    const paths = yield* currentDevPaths;
    const checkout = Option.isSome(flags.checkout)
      ? Option.some(yield* checkoutOf(flags.checkout))
      : Option.none<string>();
    const failed = yield* runPrewarms(paths, {
      force: flags.force,
      checkout: Option.getOrUndefined(checkout),
      cwdCheckout: yield* gitCheckout(process.cwd()),
    });
    if (failed) yield* setExitCode(EXIT_ERROR);
  }).pipe(Effect.catch((error) => reportFailure(error.message))),
).pipe(
  Command.withDescription(
    "Prewarm now, outside the window: this checkout's project (else every project), when its " +
      "ref moved; then shrink the local tier",
  ),
);

export const prewarmCommand = Command.make("prewarm").pipe(
  Command.withDescription(
    "Fill this Mac's cache on a schedule by running each registered project's build",
  ),
  Command.withSubcommands([addCommand, listCommand, removeCommand, runCommand]),
);
