import { Clock, Console, Effect, FileSystem, Option } from "effect";
import { readAccount } from "@warmbuild/auth/credentials";
import { currentDevPaths, type DevPaths } from "../dev.ts";
import { gitCheckout } from "../linked/repos.ts";
import { linkedWorktrees } from "../linked/worktrees.ts";
import { readLastBuild, summarize } from "../builds/tracking.ts";
import { readMode } from "../daemon/state.ts";
import { readSlots } from "../linked/worktree-slots.ts";
import { readWorktreeBuilds } from "../builds/slot-tracking.ts";
import { readDiskUsage } from "../builds/disk-usage.ts";
import { localMissCostMs } from "@warmbuild/report/cold-builds";
import { type Check, diagnose } from "../doctor/doctor.ts";
import { firstProblem, lowHitRate } from "../doctor/report.ts";
import { home } from "@warmbuild/core/environment-variables";
import { EXIT_ERROR, EXIT_OK } from "@warmbuild/core/process/exit-codes";
import { SOURCE_ROOT } from "@warmbuild/xcode/flags";
import {
  type LaunchdPid,
  pidOf,
  serves,
  type ServerState,
  serverState,
} from "../daemon/server-state.ts";
import { formatStatus, STATUS_SCHEMA_VERSION, type StatusReport, statusJson } from "./report.ts";
import { Output, printLines, waiting } from "@warmbuild/core/terminal/output";
import { VERSION } from "@warmbuild/core/version";
import { modeName } from "../cache-mode.ts";
import { prewarmStatus } from "../prewarm/status.ts";
import { lastBuildStatus, localTierStatus, worktreeStatuses } from "./report-parts.ts";

const STATUS_SELFTEST_MS = 2000;

const sourceRootLink = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const target = yield* Effect.option(fileSystem.readLink(SOURCE_ROOT));
  return Option.getOrUndefined(target);
});

interface Judged {
  readonly hits: number;
  readonly misses: number;
}

export interface StatusOptions {
  readonly json: boolean;
  readonly diagnose?: (network: boolean) => Effect.Effect<ReadonlyArray<Check>>;
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly launchdPid?: LaunchdPid;
}

const diagnosisFor = (
  paths: DevPaths,
  options: StatusOptions,
  server: ServerState,
  judged: Judged | undefined,
  httpFailures: number,
) =>
  Effect.gen(function* () {
    const serving = serves(server);
    const lowHits = judged !== undefined && lowHitRate(judged.hits, judged.misses);
    if (serving && !lowHits && httpFailures === 0) return undefined;
    const network = judged !== undefined && serving;
    const run =
      options.diagnose ??
      ((online: boolean) => diagnose({ paths, cwd: process.cwd(), network: online, server }));
    const checks = yield* run(network).pipe(Effect.option);
    return checks._tag === "Some" ? firstProblem(checks.value) : undefined;
  });

const serverStateOptions = (options: StatusOptions) => ({
  timeoutMs: STATUS_SELFTEST_MS,
  ...(options.answers ? { answers: options.answers } : {}),
  ...(options.launchdPid ? { launchdPid: options.launchdPid } : {}),
});

const diagnosisField = (diagnosis: Check | undefined) =>
  diagnosis ? { id: diagnosis.id, detail: diagnosis.detail, fix: diagnosis.fix ?? null } : null;

const statusReport = Effect.fn("statusReport")(function* (paths: DevPaths, options: StatusOptions) {
  const now = yield* Clock.currentTimeMillis;
  const server = yield* serverState(paths, serverStateOptions(options));
  const serving = serves(server);
  const account = yield* readAccount();
  const signedIn = account !== undefined && account.expiresAt > now;
  const linked = yield* linkedWorktrees(paths, pidOf(server) !== undefined);
  const builds = yield* readWorktreeBuilds(paths);
  const last = yield* readLastBuild(paths);
  const summary = last ? summarize(last.counters) : undefined;
  const missCostMs = yield* localMissCostMs(paths.store);
  const here = yield* gitCheckout(process.cwd());
  const judged: Judged | undefined = (here ? builds[here] : undefined) ?? summary;
  const httpFailures = summary?.httpFailures ?? 0;
  const diagnosis = yield* diagnosisFor(paths, options, server, judged, httpFailures);
  const usage = yield* readDiskUsage(paths);
  const mode = yield* readMode(paths);
  const sourceRoot = yield* sourceRootLink;
  const slots = yield* readSlots(paths);
  const localTier = yield* localTierStatus(paths, usage);
  const prewarm = yield* prewarmStatus(paths);
  const report: StatusReport = {
    schemaVersion: STATUS_SCHEMA_VERSION,
    generatedAt: now,
    running: serving,
    server: server.kind,
    pid: pidOf(server) ?? null,
    version: VERSION,
    mode: modeName(mode.write),
    xcconfig: paths.xcconfig,
    account: signedIn ? account.tenant : null,
    tokenExpiresAt: signedIn ? account.expiresAt : null,
    sourceRoot: sourceRoot ?? null,
    checkouts: linked.worktrees.filter((worktree) => !linked.unmappable.includes(worktree)),
    repositories: linked.repositories,
    projects: Object.fromEntries(linked.projects),
    conflicts: linked.conflicts,
    unmappable: linked.unmappable,
    worktrees: worktreeStatuses(linked.worktrees, builds, slots, usage),
    lastBuild: last ? lastBuildStatus(last, missCostMs) : null,
    localTier,
    diagnosis: diagnosisField(diagnosis),
    prewarm,
  };
  return report;
});

export const devStatus = Effect.fn("devStatus")(function* (options: StatusOptions) {
  const paths = yield* currentDevPaths;
  if (options.json) {
    const report = yield* statusReport(paths, options);
    yield* Console.log(statusJson(report));
    return report.running ? EXIT_OK : EXIT_ERROR;
  }
  const report = yield* waiting("Reading the cache's state…", statusReport(paths, options));
  const { style } = yield* Output;
  const homeDirectory = yield* home;
  yield* printLines(formatStatus(report, homeDirectory ?? "", style));
  return report.running ? EXIT_OK : EXIT_ERROR;
});
