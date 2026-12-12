import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { EXIT_TIMEOUT } from "@warmbuild/core/process/exit-codes";
import { devDoctor } from "@warmbuild/dev/doctor/doctor-command";
import { devStatus } from "@warmbuild/dev/status/status";
import { devUpdate } from "@warmbuild/dev/update/dev-update";
import { devWait } from "@warmbuild/dev/daemon/wait";
import { exitWith } from "./exit-with.ts";
import { json } from "./shared-flags.ts";

const DEFAULT_WAIT_SECONDS = 15 * 60;

export const statusCommand = Command.make("status", { json }, (flags) =>
  devStatus({ json: flags.json }).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    "Is the cache running, who is signed in, and hits, misses and MB of the last build",
  ),
);

const timeoutFlag = Flag.Int("timeout").pipe(
  Flag.withDescription(
    `Seconds to wait at most (default ${DEFAULT_WAIT_SECONDS}); then exit ${EXIT_TIMEOUT}`,
  ),
  Flag.withDefault(DEFAULT_WAIT_SECONDS),
);

export const waitCommand = Command.make("wait", { timeout: timeoutFlag }, (flags) =>
  devWait(Math.max(0, flags.timeout) * 1000).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    `Block until the cache serves builds: exit 0 when it does, ${EXIT_TIMEOUT} on --timeout, 1 ` +
      "when it is off (warmbuild wait && xcodebuild …)",
  ),
);

const offlineFlag = Flag.Boolean("offline").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Only the checks on this Mac (not CI's last fill or the latest release)"),
);

export const doctorCommand = Command.make("doctor", { json, offline: offlineFlag }, (flags) =>
  devDoctor({ json: flags.json, offline: flags.offline }).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    "Why builds miss: the server, sign-in, the xcconfig, DerivedData under /tmp, Xcode and CI's " +
      "last fill, each with its fix",
  ),
);

export const updateCommand = Command.make("update", {}, () =>
  devUpdate().pipe(Effect.catch((error) => reportFailure(error.message))),
).pipe(
  Command.withDescription(
    "Install the latest release now (checked against its SHA-256); the cache restarts on it " +
      "between builds. The daemon does this daily unless ~/.warmbuild/config.json has " +
      '"autoUpdate": false',
  ),
);
