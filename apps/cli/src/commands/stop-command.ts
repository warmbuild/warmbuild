import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { devStop } from "@warmbuild/dev/dev-stop";
import { stopCiServer } from "./server/ci-server.ts";
import { quiet } from "./shared-flags.ts";

const ciPidFlag = Flag.String("pid").pipe(
  Flag.withDescription("The server's pid file (the Action's mode)"),
  Flag.optional,
);

export const stopCommand = Command.make("stop", { pid: ciPidFlag, quiet }, (flags) =>
  Effect.gen(function* () {
    if (Option.isNone(flags.pid)) return yield* devStop({ quiet: flags.quiet });
    yield* stopCiServer(flags.pid.value);
  }),
).pipe(
  Command.withDescription(
    "Stop the cache (local builds then run without it), or with --pid a CI job's server after " +
      "its uploads finish",
  ),
);
