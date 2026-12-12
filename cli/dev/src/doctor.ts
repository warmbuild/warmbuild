import { Clock, type Duration, Effect, Option } from "effect";
import { type Account, readAccount } from "@warmbuild/auth/credentials";
import {
  programHash,
  type DevPaths,
  type Linked,
  readLastBuild,
  readRunningHash,
  readSeenBuilds,
  runningPid,
  linkedWorktrees,
  type SeenBuild,
  summarize,
  userHome,
  xcconfigEnabled,
} from "./dev.ts";
import { warmbuildUrl, xcodeXcconfigFile } from "@warmbuild/core/environment-variables";
import {
  cacheOverrides,
  harmfulOverrides,
  includePlans,
  packageDependencies,
  packagesNote,
  planDone,
} from "./project-include.ts";
import { outputIfSucceeds } from "@warmbuild/core/run-command";
import { githubRepository } from "@warmbuild/selection/git";
import { type LaunchdPid, type ServerState, serverState } from "./server-state.ts";
import { launchdXcconfig } from "./launchd-environment.ts";
import { type Mark, type Notice, noticeLines, plainStyle, type Style } from "@warmbuild/core/terminal-output";
import { DEFAULT_URL } from "@warmbuild/core/service-urls";
import { environmentTransport } from "@warmbuild/cas/http-transport";
import { Transport } from "@warmbuild/cas/transport";
import { compareVersions, latestVersion, releases } from "./update.ts";
import { VERSION } from "@warmbuild/core/version";
import { projectsOf, repoOf } from "@warmbuild/xcode/worktrees";
import { type XcodeApp, xcodeApp } from "./xcode-restart.ts";

// Why a build's hit rate is low, one check per known cause, each with the exact fix. `warmbuild
// doctor` prints them all; `warmbuild status` prints the first failing one when the last build hit
// little.

export interface Check {
  readonly id: string;
  readonly ok: boolean;
  // What was found.
  readonly detail: string;
  // The command or change that fixes it (failing checks only).
  readonly fix?: string;
  // Not checked (offline, no CI data): neither ok nor failing.
  readonly skipped?: boolean;
}

// A healthy server answers at once; a server that takes longer runs on a busy Mac.
const SELFTEST_TIMEOUT_MS = 5000;
// git answers from local files.
const GIT_TIMEOUT = "10 seconds";
// xcodebuild -version starts Xcode's toolchain, which takes a while on a cold Mac.
const XCODEBUILD_TIMEOUT = "20 seconds";
const DEFAULTS_TIMEOUT = "5 seconds";
// The CI lookup is two API calls; past this, doctor skips the check instead of hanging.
export const CI_TIMEOUT = "20 seconds";
// How many CI jobs to look through for the last push to the default branch.
const CI_JOBS = 30;
// Builds older than this say nothing about how the Mac builds now.
const RECENT_MS = 7 * 86_400_000;
// A checkout this many files away from CI's fill compiles much of itself.
const MANY_CHANGED_FILES = 50;
const HOUR_MS = 3600_000;

const git = (dir: string, args: ReadonlyArray<string>) =>
  Effect.map(outputIfSucceeds("git", ["-C", dir, ...args], { timeout: GIT_TIMEOUT }), (output) =>
    output?.trim(),
  );

const under = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

const TEMPORARY_FOLDERS = /^\/(private\/)?var\/folders\//;

export const inTmp = (path: string) =>
  under(path, "/tmp") || under(path, "/private/tmp") || TEMPORARY_FOLDERS.test(path);

const tildeIn = (home: string) => (path: string) =>
  home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

// "Xcode 26.1 Build version 17B55" (or the plist form) → the build version when there is one, else
// the marketing version.
export const xcodeBuild = (text: string) =>
  /Build version\s+(\S+)/i.exec(text)?.[1] ??
  /(\d+[A-Z]\d+[a-z]?)\b/.exec(text)?.[1] ??
  /Xcode\s+([\d.]+)/i.exec(text)?.[1];

export const xcodeLabel = (text: string) => {
  const version = /Xcode\s+([\d.]+)/i.exec(text)?.[1];
  const build = xcodeBuild(text);
  const parts = [
    version && `Xcode ${version}`,
    build && build !== version ? `(${build})` : undefined,
  ];
  return parts.filter(Boolean).join(" ") || text.trim();
};

const localXcode = Effect.map(
  outputIfSucceeds("xcodebuild", ["-version"], { timeout: XCODEBUILD_TIMEOUT }),
  (output) => output?.trim().split("\n").join(" "),
);

const xcodeDerivedDataSetting = Effect.map(
  outputIfSucceeds("defaults", ["read", "com.apple.dt.Xcode", "IDECustomDerivedDataLocation"], {
    timeout: DEFAULTS_TIMEOUT,
  }),
  (output) => output?.trim() || undefined,
);

// The newest CI job that wrote the cache: a push to the default branch.
export interface CiFill {
  readonly id: number;
  readonly sha: string;
  readonly ref: string;
  readonly createdAt: number;
  readonly xcode: string;
  // The fill job's own cache lookups.
  readonly hits: number;
  readonly misses: number;
}

type AccountSummary = Pick<Account, "tenant" | "expiresAt">;

export interface DoctorInput {
  readonly paths: DevPaths;
  readonly cwd: string;
  // Asks Warmbuild and GitHub (CI's last fill, the latest release). Off: the local checks only.
  readonly network: boolean;
  // Seams for tests.
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly launchdPid?: LaunchdPid;
  // The server's state when the caller already knows it (`status`): not asked again.
  readonly server?: ServerState;
  // What launchd gives apps, and the running Xcode app (macOS only without these seams).
  readonly launchdXcconfig?: Effect.Effect<string | undefined>;
  readonly xcodeApp?: Effect.Effect<XcodeApp | undefined>;
  readonly xcode?: Effect.Effect<string | undefined>;
  readonly xcodeDerivedData?: Effect.Effect<string | undefined>;
  readonly latest?: Effect.Effect<string, unknown>;
  readonly ci?: (repository: string) => Effect.Effect<CiFill | undefined, unknown>;
  // null: not signed in.
  readonly account?: AccountSummary | null;
  // Shows the checks as they run (doctor in a terminal); silent when left out.
  readonly progress?: DoctorProgress;
}

export interface DoctorProgress {
  // Runs one step of the checks; a terminal shows `label` with a spinner meanwhile.
  readonly step: <A, E, R>(label: string, run: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  // Each step's checks as soon as they are known, in the order `diagnose` returns them.
  readonly found: (checks: ReadonlyArray<Check>) => Effect.Effect<void>;
}

const silentProgress: DoctorProgress = {
  step: (_label, run) => run,
  found: () => Effect.void,
};

const lastFillOf = (repository: string) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    const insights = yield* transport.insights(repository, CI_JOBS);
    const job = insights.jobs.find((candidate) => candidate.event === "push") ?? insights.jobs[0];
    if (!job) return undefined;
    const stored = yield* transport.ciReportById(job.id);
    const fill: CiFill = {
      id: job.id,
      sha: job.sha,
      ref: job.ref,
      createdAt: job.createdAt,
      xcode: stored.report.job.xcode,
      hits: job.cacheHits,
      misses: job.cacheMisses,
    };
    return fill;
  });

export const ciFill = Effect.fn("ciFill")(function* (repository: string) {
  const account = yield* readAccount();
  const base = (yield* warmbuildUrl) || account?.cacheUrl || DEFAULT_URL;
  return yield* lastFillOf(repository).pipe(Effect.provide(environmentTransport(base)));
});

// What `start` and `doctor` know about CI's fill of this checkout's repository.
export type CiFillState =
  | { readonly kind: "no-checkout" }
  | { readonly kind: "not-on-github"; readonly checkout: string }
  | { readonly kind: "signed-out"; readonly repository: string }
  | { readonly kind: "unreachable"; readonly repository: string; readonly reason: string }
  | { readonly kind: "unfilled"; readonly repository: string; readonly mine: string | undefined }
  | {
      readonly kind: "filled";
      readonly repository: string;
      readonly fill: CiFill;
      // This Mac's `xcodebuild -version`, when it answered.
      readonly mine: string | undefined;
    };

export interface CiFillInput {
  readonly checkout: string | undefined;
  readonly signedIn: boolean;
  // Bounds the CI lookup and xcodebuild -version, each.
  readonly timeout: Duration.Input;
  // Seams for tests.
  readonly lookUp?:
    | ((repository: string) => Effect.Effect<CiFill | undefined, unknown>)
    | undefined;
  readonly xcode?: Effect.Effect<string | undefined> | undefined;
}

const boundedXcode = (input: CiFillInput) =>
  (input.xcode ?? localXcode).pipe(
    Effect.timeoutOption(input.timeout),
    Effect.map(Option.getOrUndefined),
  );

export const ciFillState = Effect.fn("ciFillState")(function* (input: CiFillInput) {
  const checkout = input.checkout;
  if (!checkout) return { kind: "no-checkout" } satisfies CiFillState;
  const repository = yield* githubRepository(checkout);
  if (!repository) return { kind: "not-on-github", checkout } satisfies CiFillState;
  if (!input.signedIn) return { kind: "signed-out", repository } satisfies CiFillState;
  const lookUp = (input.lookUp ?? ciFill)(repository).pipe(
    Effect.timeout(input.timeout),
    Effect.result,
  );
  const [fill, mine] = yield* Effect.all([lookUp, boundedXcode(input)], {
    concurrency: "unbounded",
  });
  if (fill._tag === "Failure") {
    const reason = messageOf(fill.failure);
    return { kind: "unreachable", repository, reason } satisfies CiFillState;
  }
  if (!fill.success) return { kind: "unfilled", repository, mine } satisfies CiFillState;
  const state: CiFillState = { kind: "filled", repository, fill: fill.success, mine };
  return state;
});

// Cache keys hold Xcode's build version: another build of Xcode never hits.
export const sameXcode = (mine: string, ci: string) => !ci || xcodeBuild(mine) === xcodeBuild(ci);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const NOT_ANSWERING_FIX =
  "warmbuild start   (in your repository; the log is ~/.warmbuild/warmbuild.log)";

const NOT_RUNNING_DETAIL = "The cache server is not running: builds run without the cache.";
const STARTING_FIX = "warmbuild wait   (returns once the cache serves builds)";

const notServingCheck = (state: ServerState): Check =>
  state.kind === "starting"
    ? {
        id: "server",
        ok: false,
        detail:
          `The cache is starting (pid ${state.pid}): builds run without it until its server ` +
          "answers.",
        fix: STARTING_FIX,
      }
    : { id: "server", ok: false, detail: NOT_RUNNING_DETAIL, fix: NOT_ANSWERING_FIX };

// A slow answer is the Mac's load, not a fault: builds still reach the server.
const runningDetail = (state: ServerState & { readonly pid: number }) =>
  state.kind === "slow"
    ? `The cache server runs (pid ${state.pid}), version ${VERSION}, but took over ` +
      `${SELFTEST_TIMEOUT_MS / 1000} s to answer: this Mac is busy. Builds still use it.`
    : `The cache server runs (pid ${state.pid}), version ${VERSION}.`;

const serverStateOf = (input: DoctorInput) =>
  input.server
    ? Effect.succeed(input.server)
    : serverState(input.paths, {
        timeoutMs: SELFTEST_TIMEOUT_MS,
        ...(input.answers ? { answers: input.answers } : {}),
        ...(input.launchdPid ? { launchdPid: input.launchdPid } : {}),
      });

const serverCheck = (input: DoctorInput) =>
  Effect.gen(function* () {
    const { paths } = input;
    const state = yield* serverStateOf(input);
    if (state.kind === "off" || state.kind === "starting") return notServingCheck(state);
    if ((yield* readRunningHash(paths)) !== (yield* programHash(paths))) {
      return {
        id: "server",
        ok: false,
        detail: "The cache server runs an older version than the one installed.",
        fix: "warmbuild start   (or wait: it restarts on the new version between builds)",
      } satisfies Check;
    }
    return { id: "server", ok: true, detail: runningDetail(state) } satisfies Check;
  });

// Builds in the Xcode app use the cache: launchd gives apps XCODE_XCCONFIG_FILE, and an open
// Xcode has it. Only on a Mac, where the Xcode app runs.
const xcodeAppChecks = (input: DoctorInput) =>
  Effect.gen(function* () {
    const seams = input.launchdXcconfig !== undefined && input.xcodeApp !== undefined;
    if (process.platform !== "darwin" && !seams) return [];
    if (!(yield* xcconfigEnabled(input.paths))) return [];
    const given = yield* input.launchdXcconfig ?? launchdXcconfig;
    if (given !== input.paths.xcconfig) return [launchdMissingCheck(given)];
    const app = yield* input.xcodeApp ?? xcodeApp;
    if (app !== undefined && app.hasVariable === false) return [xcodeWithoutVariableCheck(app)];
    return [{ id: "xcode-app", ok: true, detail: xcodeAppDetail(app) } satisfies Check];
  });

const xcodeAppDetail = (app: XcodeApp | undefined) =>
  app === undefined
    ? "launchd gives the Xcode app the Warmbuild xcconfig when it opens."
    : `The open Xcode (pid ${app.pid}) builds with the Warmbuild xcconfig.`;

const launchdMissingCheck = (given: string | undefined): Check => ({
  id: "xcode-app",
  ok: false,
  detail:
    given === undefined
      ? "launchd gives apps no XCODE_XCCONFIG_FILE: builds in the Xcode app run without the " +
        "cache."
      : `launchd gives apps XCODE_XCCONFIG_FILE=${given}, not the Warmbuild xcconfig: builds in ` +
        "the Xcode app run without the cache.",
  fix: "warmbuild start   (then quit and reopen Xcode)",
});

const xcodeWithoutVariableCheck = (app: XcodeApp): Check => ({
  id: "xcode-app",
  ok: false,
  detail:
    `The open Xcode (pid ${app.pid}) has no XCODE_XCCONFIG_FILE: it was opened before ` +
    "Warmbuild started, and its builds run without the cache.",
  fix: "Quit and reopen Xcode.",
});

const latestRelease = Effect.flatMap(releases, latestVersion);

const versionCheck = (input: DoctorInput) =>
  Effect.gen(function* () {
    const latest = yield* input.latest ?? latestRelease;
    if (compareVersions(latest, VERSION) > 0) {
      const detail = `Warmbuild ${VERSION} is installed; ${latest} is out.`;
      return { id: "version", ok: false, detail, fix: "warmbuild update" } satisfies Check;
    }
    const detail = `Warmbuild ${VERSION} is the latest release.`;
    return { id: "version", ok: true, detail } satisfies Check;
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<Check>({
        id: "version",
        ok: true,
        skipped: true,
        detail: `Could not check the latest release: ${messageOf(error)}`,
      }),
    ),
  );

const dateOf = (time: number) => new Date(time).toLocaleDateString();

const accountCheck = (account: AccountSummary | undefined, now: number): Check => {
  if (!account) {
    return {
      id: "account",
      ok: false,
      detail: "Not signed in: builds use only this Mac's cache, nothing from CI.",
      fix: "warmbuild login",
    };
  }
  if (account.expiresAt < now) {
    return {
      id: "account",
      ok: false,
      detail: `The token for ${account.tenant} expired on ${dateOf(account.expiresAt)}.`,
      fix: "warmbuild login",
    };
  }
  const detail = `Signed in to ${account.tenant} (token until ${dateOf(account.expiresAt)}).`;
  return { id: "account", ok: true, detail };
};

const requestsCheck = (paths: DevPaths) =>
  Effect.gen(function* () {
    const last = yield* readLastBuild(paths);
    const failures = last ? summarize(last.counters).httpFailures : 0;
    if (failures === 0) return [];
    const check: Check = {
      id: "requests",
      ok: false,
      detail:
        `${failures} requests to Warmbuild failed in the last build (account not approved, ` +
        "offline, or Warmbuild down).",
      fix:
        "Look at ~/.warmbuild/warmbuild.log; if it says the account is not approved, ask for " +
        "approval on the dashboard.",
    };
    return [check];
  });

// What the checks below look at: this checkout, the linked worktrees and the builds seen.
interface Surroundings {
  readonly paths: DevPaths;
  readonly now: number;
  readonly tilde: (path: string) => string;
  readonly checkout: string | undefined;
  readonly linked: Linked;
  readonly projectIncludes: boolean;
  readonly shellEnv: boolean;
  readonly packages: ReadonlyArray<string>;
  readonly harmful: ReturnType<typeof harmfulOverrides>;
  readonly recentSeen: ReadonlyArray<SeenBuild>;
}

const surroundingsOf = (input: DoctorInput, now: number) =>
  Effect.gen(function* () {
    const { paths } = input;
    const repo = yield* repoOf(input.cwd);
    const checkout = repo?.checkout;
    const daemonRuns = (yield* runningPid(paths)) !== undefined;
    const linked = yield* linkedWorktrees(paths, daemonRuns);
    const plans = checkout ? yield* includePlans(checkout) : [];
    const projectIncludes = plans.length > 0 && plans.every(planDone);
    const inspectIncludes = checkout !== undefined && projectIncludes;
    const packages = inspectIncludes ? yield* packageDependencies(checkout) : [];
    const overrides = inspectIncludes ? yield* cacheOverrides(checkout) : [];
    const seen = yield* readSeenBuilds(paths);
    const recentSeen = seen.filter(
      (build) =>
        build.endedAt !== undefined && now - (build.endedAt ?? build.startedAt) < RECENT_MS,
    );
    const surroundings: Surroundings = {
      paths,
      now,
      tilde: tildeIn(yield* userHome),
      checkout,
      linked,
      projectIncludes,
      shellEnv: (yield* xcodeXcconfigFile) === paths.xcconfig,
      packages,
      harmful: harmfulOverrides(overrides),
      recentSeen,
    };
    return surroundings;
  });

const unmappedReason = (unmapped: ReadonlyArray<string>, linked: Linked) =>
  unmapped.some((name) => linked.conflicts.includes(name))
    ? "the linked worktrees disagree on where the project is"
    : "not where the linked worktrees have it";

// A project the xcconfig has no WARMBUILD_ROOT_ for keeps its real paths in every cache key.
const linkedChecks = (around: Surroundings) =>
  Effect.gen(function* () {
    const { checkout, linked, tilde } = around;
    if (!checkout) return [];
    if (!linked.worktrees.includes(checkout)) {
      const check: Check = {
        id: "linked",
        ok: false,
        detail: `${tilde(checkout)} is not linked, so its paths are not mapped like CI's.`,
        fix: `cd ${tilde(checkout)} && warmbuild start`,
      };
      return [check];
    }
    const mine = yield* projectsOf(checkout);
    const unmapped = [...mine]
      .filter(([name, dir]) => linked.projects.get(name) !== dir)
      .map(([name]) => name);
    if (unmapped.length) {
      const verb = unmapped.length === 1 ? "is" : "are";
      const check: Check = {
        id: "mapped",
        ok: false,
        detail:
          `${unmapped.join(", ")} ${verb} not mapped to /tmp/warmbuild/src here ` +
          `(${unmappedReason(unmapped, linked)}): their keys hold this checkout's path, and ` +
          "nothing from CI hits.",
        fix:
          "warmbuild status lists the projects; check out the default branch in the other " +
          "worktrees, or warmbuild start in this one",
      };
      return [check];
    }
    if (mine.size === 0) return [];
    const names = [...mine.keys()].join(", ");
    const check: Check = {
      id: "mapped",
      ok: true,
      detail: `Every project here maps to /tmp/warmbuild/src (${names}).`,
    };
    return [check];
  });

const timeOf = (time: number) => new Date(time).toLocaleTimeString();

const newestFirst = (builds: ReadonlyArray<SeenBuild>) => [...builds].reverse();

// A build that asked the daemon's server nothing without the xcconfig. A build with the cache
// settings on its command line (`warmbuild run`) asks a server of its own and needs no xcconfig.
const missedXcconfig = (build: SeenBuild) =>
  build.asked === false && build.xcconfigEnv === false && build.settingsInArgs !== true;

// Did builds use the Warmbuild xcconfig?
const xcconfigCheck = (around: Surroundings): Check => {
  const { checkout, projectIncludes, shellEnv, packages, harmful, paths, tilde } = around;
  const xcconfig = paths.xcconfig;
  const unasked = newestFirst(around.recentSeen).find(missedXcconfig);
  const lastHere = checkout
    ? newestFirst(around.recentSeen).find((build) => build.worktree === checkout)
    : undefined;
  const unaskedExcused =
    unasked?.worktree !== undefined && unasked.worktree === checkout && projectIncludes;
  if (unasked && !unaskedExcused) {
    return {
      id: "xcconfig",
      ok: false,
      detail:
        `The xcodebuild in ${tilde(unasked.worktree ?? "?")} at ${timeOf(unasked.startedAt)} ` +
        "did not use the Warmbuild xcconfig (no XCODE_XCCONFIG_FILE in its environment, and " +
        "it asked the cache nothing).",
      fix: projectIncludes
        ? "Its project includes Warmbuild now; build again."
        : "warmbuild start --add-include   (in that repository; commit the line) — or run " +
          `xcodebuild with XCODE_XCCONFIG_FILE="${xcconfig}"`,
    };
  }
  // `warmbuild run` passes the cache settings itself (and drops XCODE_XCCONFIG_FILE, which would
  // outrank them), so a checkout built with it needs neither the variable nor the include.
  if (checkout && !shellEnv && lastHere?.settingsInArgs === true) {
    return {
      id: "xcconfig",
      ok: true,
      detail:
        `The last build here (${timeOf(lastHere.startedAt)}) ran through warmbuild run, which ` +
        "passes the cache settings itself.",
    };
  }
  if (checkout && !projectIncludes && !shellEnv) {
    return {
      id: "xcconfig",
      ok: false,
      detail:
        "xcodebuild in this shell does not use Warmbuild: XCODE_XCCONFIG_FILE is not set here " +
        "and the project does not include it.",
      fix:
        'warmbuild start --add-include   (adds #include? "warmbuild.local.xcconfig" to the ' +
        `project; commit it) — or: export XCODE_XCCONFIG_FILE="${xcconfig}"`,
    };
  }
  if (checkout && projectIncludes && !shellEnv && packages.length) {
    // The include covers the project's own targets; Swift package targets never read it.
    return {
      id: "xcconfig",
      ok: false,
      detail:
        "The project includes the Warmbuild xcconfig, but only its own targets read it. " +
        `${packagesNote(packages, xcconfig)} XCODE_XCCONFIG_FILE is not set in this shell.`,
      fix:
        `export XCODE_XCCONFIG_FILE="${xcconfig}"   (in ~/.zshrc; the Xcode app gets it from ` +
        "launchd)",
    };
  }
  const lastHereMissed = lastHere?.xcconfigEnv === false && lastHere.settingsInArgs !== true;
  if (checkout && projectIncludes && lastHereMissed && packages.length) {
    return {
      id: "xcconfig",
      ok: false,
      detail:
        `The last xcodebuild here (${timeOf(lastHere.startedAt)}) ran without ` +
        "XCODE_XCCONFIG_FILE: the project's own targets used the cache, its Swift packages " +
        `(${packages.join(", ")}) did not.`,
      fix: `Build with XCODE_XCCONFIG_FILE="${xcconfig}" (this shell has it now).`,
    };
  }
  if (checkout && projectIncludes && !shellEnv && harmful.length) {
    const settings = harmful.map(
      (override) => `${override.file} sets ${override.names.join(", ")}`,
    );
    return {
      id: "xcconfig",
      ok: false,
      detail: `${settings.join("; ")} for the project or its targets, which wins over the include.`,
      fix: `Remove those settings, or export XCODE_XCCONFIG_FILE="${xcconfig}" (it wins over them)`,
    };
  }
  if (shellEnv) {
    return {
      id: "xcconfig",
      ok: true,
      detail: "XCODE_XCCONFIG_FILE points at the Warmbuild xcconfig in this shell.",
    };
  }
  if (!checkout) {
    return {
      id: "xcconfig",
      ok: true,
      skipped: true,
      detail:
        "Not in a repository, so no project to check: run warmbuild doctor in your checkout to " +
        "see whether its builds use the Warmbuild xcconfig.",
    };
  }
  return {
    id: "xcconfig",
    ok: true,
    detail:
      "The project includes the Warmbuild xcconfig, and it has no Swift packages the include " +
      "would miss.",
  };
};

// DerivedData and worktrees under /tmp: Swift compilations never hit there.
const derivedDataCheck = (input: DoctorInput, around: Surroundings) =>
  Effect.gen(function* () {
    const tmpBuilds = around.recentSeen.filter(
      (build) => build.derivedData !== undefined && inTmp(build.derivedData),
    );
    const custom = yield* input.xcodeDerivedData ?? xcodeDerivedDataSetting;
    const tmpWorktrees = around.linked.worktrees.filter(inTmp);
    const lastTmpBuild = tmpBuilds.at(-1);
    if (lastTmpBuild) {
      return {
        id: "derived-data",
        ok: false,
        detail:
          `xcodebuild ran with -derivedDataPath ${lastTmpBuild.derivedData} (under /tmp): ` +
          "compilations that use the project's C modules, and the Swift code importing them, " +
          "never hit there.",
        fix:
          "Drop -derivedDataPath (Xcode's default works) or use a folder in your home " +
          "directory, e.g. -derivedDataPath ~/Library/Developer/Xcode/DerivedData/<name>",
      } satisfies Check;
    }
    if (custom && inTmp(custom)) {
      return {
        id: "derived-data",
        ok: false,
        detail: `Xcode keeps DerivedData in ${custom} (under /tmp).`,
        fix: "Xcode > Settings > Locations > Derived Data: Default",
      } satisfies Check;
    }
    if (tmpWorktrees.length) {
      const count =
        tmpWorktrees.length === 1
          ? "1 linked worktree is"
          : `${tmpWorktrees.length} linked worktrees are`;
      return {
        id: "derived-data",
        ok: false,
        detail:
          `${count} under /tmp (${around.tilde(tmpWorktrees[0]!)}): Swift compilations there ` +
          "miss.",
        fix: "Make worktrees in your home directory (git worktree add ~/src/<name> …).",
      } satisfies Check;
    }
    return {
      id: "derived-data",
      ok: true,
      detail: "No DerivedData or worktree under /tmp.",
    } satisfies Check;
  });

const xcodeCheck = (mine: string | undefined, fill: CiFill): Array<Check> => {
  if (!mine) return [];
  if (!sameXcode(mine, fill.xcode)) {
    const check: Check = {
      id: "xcode",
      ok: false,
      detail:
        `This Mac has ${xcodeLabel(mine)}; CI's last fill (job ${fill.id}) used ` +
        `${xcodeLabel(fill.xcode)}. Keys differ between Xcode builds.`,
      fix:
        "Use the same Xcode as CI (xcode-select -s /Applications/<that Xcode>.app, or " +
        `DEVELOPER_DIR=…), or move CI to ${xcodeLabel(mine)}.`,
    };
    return [check];
  }
  return [{ id: "xcode", ok: true, detail: `Same Xcode as CI's last fill (${xcodeLabel(mine)}).` }];
};

const countLines = (text: string | undefined) => (text ?? "").split("\n").filter(Boolean).length;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// How far this checkout is from the commit CI filled.
const fillDistanceCheck = (checkout: string, fill: CiFill, now: number) =>
  Effect.gen(function* () {
    const short = fill.sha.slice(0, 8);
    const branch = fill.ref.replace(/^refs\/heads\//, "");
    const hasCommit = yield* git(checkout, ["cat-file", "-e", `${fill.sha}^{commit}`]);
    if (hasCommit === undefined) {
      return {
        id: "ci",
        ok: false,
        detail: `CI last filled ${branch} at ${short}, which this checkout does not have.`,
        fix: "git fetch",
      } satisfies Check;
    }
    const behindOutput = yield* git(checkout, [
      "rev-list",
      "--count",
      `${fill.sha}..origin/${branch}`,
    ]);
    const behind = Number(behindOutput ?? "0");
    const changed = countLines(yield* git(checkout, ["diff", "--name-only", fill.sha, "HEAD"]));
    const age = Math.round((now - fill.createdAt) / HOUR_MS);
    if (behind > 0) {
      return {
        id: "ci",
        ok: false,
        detail:
          `CI has not built ${branch} since ${short} (${age} h ago); ` +
          `${plural(behind, "newer commit")} on origin/${branch} are not in the cache.`,
        fix:
          `Let CI build ${branch} (push, or re-run the workflow on ${branch}); until then expect ` +
          "misses in what changed.",
      } satisfies Check;
    }
    if (changed > MANY_CHANGED_FILES) {
      return {
        id: "ci",
        ok: false,
        detail:
          `This checkout differs from CI's last fill (${branch} at ${short}) in ${changed} ` +
          "files: what they touch compiles locally.",
        fix:
          `Rebase on origin/${branch} (git fetch && git rebase origin/${branch}) once CI has ` +
          "built it.",
      } satisfies Check;
    }
    return {
      id: "ci",
      ok: true,
      detail:
        `CI filled ${branch} at ${short} ${age} h ago; this checkout differs from it in ` +
        `${plural(changed, "file")}.`,
    } satisfies Check;
  });

const ADD_ACTION_FIX =
  "Add - uses: warmbuild/action@v1 before xcodebuild in the workflow that builds the default " +
  "branch, and push.";

// CI: its Xcode and the commit it last filled.
const ciChecks = (state: CiFillState, around: Surroundings) =>
  Effect.gen(function* () {
    if (state.kind === "unreachable") {
      const detail = `Could not read CI's reports for ${state.repository}: ${state.reason}`;
      return [{ id: "ci", ok: true, skipped: true, detail } satisfies Check];
    }
    if (state.kind === "unfilled") {
      const check: Check = {
        id: "ci",
        ok: false,
        detail:
          `CI has not reported a build of ${state.repository} yet, so there is nothing ` +
          "to hit.",
        fix: ADD_ACTION_FIX,
      };
      return [check];
    }
    if (state.kind !== "filled") return [];
    const xcode = xcodeCheck(state.mine, state.fill);
    if (!around.checkout) return xcode;
    return [...xcode, yield* fillDistanceCheck(around.checkout, state.fill, around.now)];
  });

const accountOf = (input: DoctorInput) =>
  Effect.gen(function* () {
    if (input.account !== undefined) return input.account ?? undefined;
    return yield* readAccount();
  });

const one = (check: Check): ReadonlyArray<Check> => [check];

// The checks in the order doctor lists them; each step reports its checks to `progress` as soon as
// they are known.
export const diagnose = Effect.fn("diagnose")(function* (input: DoctorInput) {
  const progress = input.progress ?? silentProgress;
  const checked = <E, R>(label: string, run: Effect.Effect<ReadonlyArray<Check>, E, R>) =>
    progress.step(label, run).pipe(Effect.tap(progress.found));
  const known = (checks: ReadonlyArray<Check>) => Effect.as(progress.found(checks), checks);
  const now = yield* Clock.currentTimeMillis;
  const server = yield* checked("Checking the cache server…", Effect.map(serverCheck(input), one));
  const version = input.network
    ? yield* checked("Looking for a newer release…", Effect.map(versionCheck(input), one))
    : [];
  const account = yield* progress.step("Reading the sign-in…", accountOf(input));
  const signIn = yield* known([accountCheck(account, now)]);
  const requests = yield* checked("Reading the last build…", requestsCheck(input.paths));
  const around = yield* progress.step("Looking at this checkout…", surroundingsOf(input, now));
  const linked = yield* checked("Checking the linked worktrees…", linkedChecks(around));
  const xcconfig = yield* known([xcconfigCheck(around)]);
  const xcodeAppFound = yield* checked("Checking the Xcode app…", xcodeAppChecks(input));
  const derivedData = yield* checked(
    "Checking DerivedData…",
    Effect.map(derivedDataCheck(input, around), one),
  );
  const ci = input.network
    ? yield* checked("Asking Warmbuild about CI's last fill…", ciStep(input, around, account))
    : [];
  const checks: Array<Check> = [
    ...server,
    ...version,
    ...signIn,
    ...requests,
    ...linked,
    ...xcconfig,
    ...xcodeAppFound,
    ...derivedData,
    ...ci,
  ];
  return checks;
});

// CI's last fill of this checkout's repository, and how this Mac compares with it.
const ciStep = (input: DoctorInput, around: Surroundings, account: AccountSummary | undefined) =>
  Effect.gen(function* () {
    const state = yield* ciFillState({
      checkout: around.checkout,
      signedIn: account !== undefined,
      timeout: CI_TIMEOUT,
      lookUp: input.ci,
      xcode: input.xcode,
    });
    return yield* ciChecks(state, around);
  });

// The one check whose failure means builds run without the cache at all.
const CACHE_OFF_CHECK = "server";

const checkMark = (check: Check): Mark => {
  if (check.skipped) return "skip";
  if (check.ok) return "ok";
  return check.id === CACHE_OFF_CHECK ? "fail" : "warn";
};

// A fix that starts like this is a command to copy, unless it goes on as a sentence (a ";").
const COMMAND_FIX = /^(warmbuild|git|export|cd) /;
// Fixes that are commands say where or why after three spaces: "warmbuild start   (in …)".
const FIX_COMMENT = "   (";

export const fixParts = (fix: string): Pick<Notice, "more" | "command" | "note"> => {
  const [command = fix, ...comment] = fix.split(FIX_COMMENT);
  const isCommand = COMMAND_FIX.test(command) && !command.includes(";");
  if (!isCommand) return { more: [`fix: ${fix}`] };
  if (comment.length === 0) return { command };
  return { command, note: `(${comment.join(FIX_COMMENT)}` };
};

export const checkNotice = (check: Check): Notice => {
  const notice: Notice = { mark: checkMark(check), text: check.detail };
  if (check.ok || !check.fix) return notice;
  return { ...notice, ...fixParts(check.fix) };
};

export const checkLines = (checks: ReadonlyArray<Check>, style: Style = plainStyle) =>
  checks.flatMap((check) => noticeLines(style, checkNotice(check)));

export const doctorSummary = (checks: ReadonlyArray<Check>, style: Style = plainStyle) => {
  const failing = checks.filter((check) => !check.ok).length;
  return style.strong(failing ? `${plural(failing, "problem")} found.` : "No problems found.");
};

export const formatChecks = (checks: ReadonlyArray<Check>, style: Style = plainStyle) => [
  ...checkLines(checks, style),
  "",
  doctorSummary(checks, style),
];

// The order `status` picks the one cause to name: what stops the cache before what lowers hits.
const PRIORITY = [
  "server",
  "account",
  "requests",
  "xcconfig",
  "linked",
  "derived-data",
  "xcode",
  "ci",
  "version",
];

export const firstProblem = (checks: ReadonlyArray<Check>) =>
  checks
    .filter((check) => !check.ok && !check.skipped)
    .sort((a, b) => PRIORITY.indexOf(a.id) - PRIORITY.indexOf(b.id))[0];

// Fewer lookups than this say nothing about the cache: a no-op build.
const MIN_LOOKUPS = 20;
// Under half the lookups hitting is worth explaining.
const LOW_HIT_RATE = 0.5;

// A build worth explaining: enough lookups, under half of them hits.
export const lowHitRate = (hits: number, misses: number) =>
  hits + misses >= MIN_LOOKUPS && hits / (hits + misses) < LOW_HIT_RATE;

// Under this, "N h ago" reads better than "N days ago".
const DAYS_FROM_HOURS = 48;
const DAY_MS = 24 * HOUR_MS;

export const agoText = (time: number, now: number) => {
  const elapsed = Math.max(0, now - time);
  if (elapsed < HOUR_MS) return "under an hour ago";
  if (elapsed < DAYS_FROM_HOURS * HOUR_MS) return `${Math.round(elapsed / HOUR_MS)} h ago`;
  return `${Math.round(elapsed / DAY_MS)} days ago`;
};

const fillHitRate = (fill: CiFill) => {
  const lookups = fill.hits + fill.misses;
  if (lookups === 0) return "";
  return `, its own hit rate ${Math.round((100 * fill.hits) / lookups)}%`;
};

const fillWhen = (fill: CiFill, now: number) => {
  const branch = fill.ref.replace(/^refs\/heads\//, "");
  const short = fill.sha.slice(0, 8);
  return `${branch} at ${short}, ${agoText(fill.createdAt, now)}${fillHitRate(fill)}`;
};

const WHAT_FILLS = "The GitHub Action warmbuild/action@v1 fills it on a push to the default branch";

const filledNotices = (
  repository: string,
  fill: CiFill,
  mine: string | undefined,
  now: number,
): ReadonlyArray<Notice> => {
  const ci = xcodeLabel(fill.xcode);
  const when = fillWhen(fill, now);
  if (!mine) {
    return [
      { mark: "ok", text: `CI has filled the cache for ${repository} with ${ci} (${when}).` },
      {
        mark: "skip",
        text:
          "Could not read this Mac's Xcode (xcodebuild -version): builds hit only with that " +
          "same Xcode version.",
      },
    ];
  }
  if (sameXcode(mine, fill.xcode)) {
    const text = `CI has filled the cache for ${repository} with ${ci}, as this Mac has (${when}).`;
    return [{ mark: "ok", text }];
  }
  return [
    {
      mark: "warn",
      text:
        `CI has filled the cache for ${repository} with ${ci} (${when}), not with this Mac's ` +
        `${xcodeLabel(mine)}: a different Xcode version never hits, so builds compile locally.`,
      more: [`Use the same Xcode as CI (xcode-select -s), or move CI to ${xcodeLabel(mine)}.`],
    },
  ];
};

const unfilledNotice = (repository: string, mine: string | undefined): Notice => {
  const xcode = mine ? `with ${xcodeLabel(mine)}, as this Mac has` : "with this Mac's Xcode";
  return {
    mark: "warn",
    text:
      `CI has not filled the cache for ${repository} yet: builds compile locally until it ` +
      "does.",
    more: [`${WHAT_FILLS}, building ${xcode}; a different Xcode version never hits.`],
  };
};

// What `start` says about CI's fill: one or two notices, none outside a checkout.
export const ciFillNotices = (state: CiFillState, now: number): ReadonlyArray<Notice> => {
  if (state.kind === "no-checkout") return [];
  if (state.kind === "not-on-github") {
    const text =
      "CI cache: this repository has no GitHub remote (origin), so CI cannot fill the cache " +
      "for it; builds use only this Mac's cache.";
    return [{ mark: "skip", text }];
  }
  if (state.kind === "signed-out") {
    const text =
      `CI cache: not signed in, so whether CI has filled it for ${state.repository} is ` +
      "unknown and nothing from CI hits. Run:";
    return [{ mark: "warn", text, command: "warmbuild login" }];
  }
  if (state.kind === "unreachable") {
    const text =
      `CI cache: could not ask Warmbuild whether CI has filled it for ${state.repository} ` +
      `(offline? ${state.reason}). warmbuild doctor checks again.`;
    return [{ mark: "skip", text }];
  }
  if (state.kind === "unfilled") return [unfilledNotice(state.repository, state.mine)];
  return filledNotices(state.repository, state.fill, state.mine, now);
};
