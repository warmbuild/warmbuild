import { Console, Effect, Ref } from "effect";
import type { StatName } from "@warmbuild/cas/stats";
import { summarize } from "@warmbuild/dev/builds/tracking";
import { localMissCostMs, rememberColdBuild } from "@warmbuild/report/cold-builds";
import {
  buildLogCounts,
  countedLookups,
  runLookups,
  type RunLookups,
  runSummaryLine,
} from "@warmbuild/report/run-summary";
import { estimatedSavedMs } from "@warmbuild/core/saved-line";
import { Output } from "@warmbuild/core/terminal/output";

export interface RunBuild {
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly startedAt: number;
  readonly durationMs: number;
}

// On stderr, so a formatter piped to xcodebuild's output keeps it.
const printSavings = (storeDir: string, lookups: RunLookups, durationMs: number) =>
  Effect.gen(function* () {
    const counted = countedLookups(lookups);
    yield* rememberColdBuild(storeDir, { ...counted, durationMs });
    const missCostMs = yield* localMissCostMs(storeDir);
    const savedMs = estimatedSavedMs(counted.hits, missCostMs);
    const style = (yield* Output).errorStyle;
    const line = runSummaryLine(lookups, savedMs, style);
    yield* Console.error(`${style.dim("warmbuild:")} ${line}`);
  });

const lookupsOfBuild = (counters: Readonly<Record<StatName, number>>, build: RunBuild) =>
  Effect.gen(function* () {
    const summary = summarize(counters);
    const server = { hits: summary.hits, misses: summary.misses };
    if (server.hits + server.misses > 0) return runLookups(server, undefined);
    const fromLog = yield* buildLogCounts(build.args, build.cwd, build.startedAt);
    return runLookups(server, fromLog);
  });

export const endRunBuild =
  (storeDir: string, runBuild: Ref.Ref<RunBuild>, exitWithBuild: Effect.Effect<never>) =>
  (counters: Readonly<Record<StatName, number>>) =>
    Effect.gen(function* () {
      const build = yield* Ref.get(runBuild);
      const lookups = yield* lookupsOfBuild(counters, build);
      yield* printSavings(storeDir, lookups, build.durationMs);
      return yield* exitWithBuild;
    });
