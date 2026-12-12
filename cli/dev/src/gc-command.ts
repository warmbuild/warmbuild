import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/command-failure";
import { currentDevPaths, readConfig } from "./dev.ts";
import { localTierMaxSize } from "@warmbuild/core/environment-variables";
import {
  collectGarbage,
  DEFAULT_MAX_BYTES,
  formatBytes,
  isDiskLow,
  lowDiskWarning,
  maxBytesFrom,
  type SweepSummary,
  sweepLine,
} from "@warmbuild/cas/local-tier-gc";

// `warmbuild gc`: one sweep of the local tier now, the same one the server runs in the
// background. Safe while the server runs: a file removed under a build is a local miss, which
// the remote cache answers; files used in the last minutes are kept.

const printSummary = (summary: SweepSummary, json: boolean) =>
  Effect.gen(function* () {
    if (json) return yield* Console.log(JSON.stringify(summary, null, 2));
    yield* Console.log(`warmbuild: ${sweepLine(summary)}`);
    if (summary.freeBytes !== null) {
      yield* Console.log(`  disk: ${formatBytes(summary.freeBytes)} free`);
    }
    if (isDiskLow(summary.freeBytes)) {
      yield* Console.error(`warmbuild: ${lowDiskWarning(summary.freeBytes!)}`);
    }
  });

interface GcFlags {
  readonly dir: Option.Option<string>;
  readonly maxSize: Option.Option<string>;
  readonly json: boolean;
}

export const runGc = Effect.fn("runGc")(function* (flags: GcFlags) {
  const paths = yield* currentDevPaths;
  const config = yield* readConfig(paths);
  const maxBytes = yield* maxBytesFrom([
    Option.getOrUndefined(flags.maxSize),
    config.maxSize,
    yield* localTierMaxSize,
  ]);
  const dir = Option.getOrElse(flags.dir, () => paths.store);
  const summary = yield* collectGarbage(dir, { maxBytes });
  yield* printSummary(summary, flags.json);
});

export const gcCommand = Command.make(
  "gc",
  {
    dir: Flag.String("dir").pipe(
      Flag.withDescription("Local tier directory (default ~/.warmbuild/store)"),
      Flag.optional,
    ),
    maxSize: Flag.String("max-size").pipe(
      Flag.withDescription(
        "Shrink the local tier below this, e.g. 20G or 512MiB (default: maxSize in " +
          `~/.warmbuild/config.json, WARMBUILD_MAX_SIZE, else ${formatBytes(DEFAULT_MAX_BYTES)})`,
      ),
      Flag.optional,
    ),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON")),
  },
  (flags) =>
    runGc(flags).pipe(Effect.catchTag("InvalidSize", (error) => reportFailure(error.message))),
).pipe(
  Command.withDescription(
    "Shrink Warmbuild's local tier to its size cap now, least recently used files first " +
      "(the server also does this in the background); never touches Xcode's DerivedData",
  ),
);
