import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { currentDevPaths, type DevPaths } from "./dev.ts";
import { readConfig } from "./dev-config.ts";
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
} from "@warmbuild/cas/local-tier/gc";

const printSummary = Effect.fnUntraced(function* (summary: SweepSummary, json: boolean) {
  if (json) {
    yield* Console.log(JSON.stringify(summary, null, 2));
    return;
  }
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

const sweep = Effect.fnUntraced(function* (
  paths: DevPaths,
  dir: string,
  maxSize: string | undefined,
) {
  const config = yield* readConfig(paths);
  const environmentMaxSize = yield* localTierMaxSize;
  const maxBytes = yield* maxBytesFrom([maxSize, config.maxSize, environmentMaxSize]);
  return yield* collectGarbage(dir, { maxBytes });
});

export const sweepLocalTier = Effect.fn("sweepLocalTier")(function* (paths: DevPaths) {
  return yield* sweep(paths, paths.store, undefined);
});

export const runGc = Effect.fn("runGc")(function* (flags: GcFlags) {
  const paths = yield* currentDevPaths;
  const dir = Option.getOrElse(flags.dir, () => paths.store);
  const summary = yield* sweep(paths, dir, Option.getOrUndefined(flags.maxSize));
  yield* printSummary(summary, flags.json);
});

const runGcReportingBadSize = (flags: GcFlags) =>
  runGc(flags).pipe(Effect.catchTag("InvalidSize", (error) => reportFailure(error.message)));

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
  runGcReportingBadSize,
).pipe(
  Command.withDescription(
    "Shrink Warmbuild's local tier to its size cap now, least recently used files first " +
      "(the server also does this in the background); never touches Xcode's DerivedData",
  ),
);
