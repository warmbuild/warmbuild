import { Clock, Effect } from "effect";
import { type Account, readAccount } from "./Credentials.ts";
import {
  programHash,
  type DevPaths,
  type Linked,
  readLastBuild,
  readRunningHash,
  readSeenBuilds,
  runningPid,
  scanLinked,
  type SeenBuild,
  summarize,
  userHome,
  xcconfigEnabled,
} from "./Dev.ts";
import { warmbuildUrl, xcodeXcconfigFile } from "./environment-variables.ts";
import {
  cacheOverrides,
  harmfulOverrides,
  includePlans,
  packageDependencies,
  packagesNote,
  planDone,
} from "./ProjectInclude.ts";
import { outputIfSucceeds } from "./run-command.ts";
import { githubRepository } from "./selection/Git.ts";
import { selftest } from "./Selftest.ts";
import { DEFAULT_URL } from "./service-urls.ts";
import { environmentTransport, Transport } from "./Transport.ts";
import { compareVersions, latestVersion, releases } from "./Update.ts";
import { VERSION } from "./Version.ts";
import { projectsOf, repoOf } from "./Worktrees.ts";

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

// A healthy server answers at once; a busy Mac still answers within this.
const SELFTEST_TIMEOUT_MS = 5000;
// git answers from local files.
const GIT_TIMEOUT = "10 seconds";
// xcodebuild -version starts Xcode's toolchain, which takes a while on a cold Mac.
const XCODEBUILD_TIMEOUT = "20 seconds";
const DEFAULTS_TIMEOUT = "5 seconds";
// The CI lookup is two API calls; past this, doctor skips the check instead of hanging.
const CI_TIMEOUT = "20 seconds";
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
}

type AccountSummary = Pick<Account, "tenant" | "expiresAt">;

export interface DoctorInput {
  readonly paths: DevPaths;
  readonly cwd: string;
  // Asks Warmbuild and GitHub (CI's last fill, the latest release). Off: the local checks only.
  readonly network: boolean;
  // Seams for tests.
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly xcode?: Effect.Effect<string | undefined>;
  readonly xcodeDerivedData?: Effect.Effect<string | undefined>;
  readonly latest?: Effect.Effect<string, unknown>;
  readonly ci?: (repository: string) => Effect.Effect<CiFill | undefined, unknown>;
  // null: not signed in.
  readonly account?: AccountSummary | null;
}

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
    };
    return fill;
  });

export const ciFill = Effect.fn("ciFill")(function* (repository: string) {
  const account = yield* readAccount();
  const base = (yield* warmbuildUrl) || account?.cacheUrl || DEFAULT_URL;
  return yield* lastFillOf(repository).pipe(
    Effect.provide(environmentTransport(base)),
    Effect.timeout(CI_TIMEOUT),
  );
});

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const NOT_ANSWERING_FIX =
  "warmbuild start   (in your repository; the log is ~/.warmbuild/warmbuild.log)";

const serverCheck = (input: DoctorInput) =>
  Effect.gen(function* () {
    const { paths } = input;
    const pid = yield* runningPid(paths);
    const answers =
      input.answers ?? ((socket: string) => Effect.scoped(selftest(socket, SELFTEST_TIMEOUT_MS)));
    const enabled = yield* xcconfigEnabled(paths);
    const serving = pid !== undefined && enabled && (yield* answers(paths.socket));
    if (!serving) {
      const detail =
        pid === undefined
          ? "The cache server is not running: builds run without the cache."
          : "The cache server runs but does not answer.";
      return { id: "server", ok: false, detail, fix: NOT_ANSWERING_FIX } satisfies Check;
    }
    if ((yield* readRunningHash(paths)) !== (yield* programHash(paths))) {
      return {
        id: "server",
        ok: false,
        detail: "The cache server runs an older version than the one installed.",
        fix: "warmbuild start   (or wait: it restarts on the new version between builds)",
      } satisfies Check;
    }
    const detail = `The cache server runs (pid ${pid}), version ${VERSION}.`;
    return { id: "server", ok: true, detail } satisfies Check;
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
    const linked = yield* scanLinked(paths);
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

// Did builds use the Warmbuild xcconfig?
const xcconfigCheck = (around: Surroundings): Check => {
  const { checkout, projectIncludes, shellEnv, packages, harmful, paths, tilde } = around;
  const xcconfig = paths.xcconfig;
  const unasked = newestFirst(around.recentSeen).find(
    (build) => build.asked === false && build.xcconfigEnv === false,
  );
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
  if (checkout && projectIncludes && lastHere?.xcconfigEnv === false && packages.length) {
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
  return {
    id: "xcconfig",
    ok: true,
    detail: shellEnv
      ? "XCODE_XCCONFIG_FILE points at the Warmbuild xcconfig in this shell."
      : "The project includes the Warmbuild xcconfig, and it has no Swift packages the include " +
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
  if (fill.xcode && xcodeBuild(mine) !== xcodeBuild(fill.xcode)) {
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

// CI: its Xcode and the commit it last filled.
const ciChecks = (input: DoctorInput, around: Surroundings, repository: string) =>
  Effect.gen(function* () {
    const lookUp = input.ci ?? ciFill;
    const fill = yield* lookUp(repository).pipe(Effect.result);
    if (fill._tag === "Failure") {
      const detail = `Could not read CI's reports for ${repository}: ${messageOf(fill.failure)}`;
      return [{ id: "ci", ok: true, skipped: true, detail } satisfies Check];
    }
    if (!fill.success) {
      const check: Check = {
        id: "ci",
        ok: false,
        detail: `CI has not reported a build of ${repository} yet, so there is nothing to hit.`,
        fix:
          "Add - uses: warmbuild/action@v1 before xcodebuild in the workflow that builds the " +
          "default branch, and push.",
      };
      return [check];
    }
    const mine = yield* input.xcode ?? localXcode;
    const xcode = xcodeCheck(mine, fill.success);
    if (!around.checkout) return xcode;
    return [...xcode, yield* fillDistanceCheck(around.checkout, fill.success, around.now)];
  });

const accountOf = (input: DoctorInput) =>
  Effect.gen(function* () {
    if (input.account !== undefined) return input.account ?? undefined;
    return yield* readAccount();
  });

export const diagnose = Effect.fn("diagnose")(function* (input: DoctorInput) {
  const now = yield* Clock.currentTimeMillis;
  const server = yield* serverCheck(input);
  const version = input.network ? [yield* versionCheck(input)] : [];
  const account = yield* accountOf(input);
  const requests = yield* requestsCheck(input.paths);
  const around = yield* surroundingsOf(input, now);
  const linked = yield* linkedChecks(around);
  const derivedData = yield* derivedDataCheck(input, around);
  const repository = around.checkout ? yield* githubRepository(around.checkout) : undefined;
  const askCi = input.network && repository !== undefined && account !== undefined;
  const ci = askCi ? yield* ciChecks(input, around, repository) : [];
  const checks: Array<Check> = [
    server,
    ...version,
    accountCheck(account, now),
    ...requests,
    ...linked,
    xcconfigCheck(around),
    derivedData,
    ...ci,
  ];
  return checks;
});

const checkMark = (check: Check) => {
  if (check.skipped) return "?";
  return check.ok ? "ok" : "!!";
};

export const formatChecks = (checks: ReadonlyArray<Check>) => {
  const lines: Array<string> = [];
  for (const check of checks) {
    lines.push(`${checkMark(check)}  ${check.detail}`);
    if (!check.ok && check.fix) lines.push(`    fix: ${check.fix}`);
  }
  const failing = checks.filter((check) => !check.ok).length;
  lines.push("", failing ? `${plural(failing, "problem")} found.` : "No problems found.");
  return lines;
};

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
