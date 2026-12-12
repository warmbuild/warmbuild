import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { CiReport } from "@warmbuild/api/CiReport";
import {
  Array as Arr,
  Clock,
  Config,
  Console,
  Deferred,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Ref,
  References,
  Terminal,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { analyticsCommands } from "@warmbuild/dev/analytics-commands";
import { reportFailure } from "@warmbuild/core/command-failure";
import { crashLog, crashSummary, type Uploaded } from "@warmbuild/crash/summary";
import { readAccount, SecretStore } from "@warmbuild/auth/credentials";
import { localMissCostMs, rememberColdBuild } from "@warmbuild/report/cold-builds";
import {
  currentDevPaths,
  gitCheckout,
  readRepos,
  SLOTS,
  slotSockets,
  summarize,
} from "@warmbuild/dev/dev";
import { devDoctor } from "@warmbuild/dev/dev-doctor-command";
import { devLink } from "@warmbuild/dev/dev-link";
import { devStart } from "@warmbuild/dev/dev-start";
import { devStatus } from "@warmbuild/dev/dev-status";
import { devStop } from "@warmbuild/dev/dev-stop";
import { devUpdate } from "@warmbuild/dev/dev-update";
import { devWait } from "@warmbuild/dev/dev-commands";
import { runDaemon } from "@warmbuild/dev/daemon";
import { DEFAULT_MAX_BYTES, formatBytes, maxBytesFrom } from "@warmbuild/cas/local-tier-gc";
import {
  githubActionsSet,
  githubRepository as githubRepositoryVariable,
  inGitHubActions,
  localTierMaxSize,
  xcodeXcconfigFile,
} from "@warmbuild/core/environment-variables";
import {
  EXIT_ERROR,
  EXIT_OK,
  EXIT_TIMEOUT,
  EXIT_USAGE,
  helpExitCode,
  isShowHelp,
} from "@warmbuild/core/exit-codes";
import { exists, readTextIfPresent, removeIfPresent } from "@warmbuild/core/files";
import { linkedBuildSettings, SOURCE_ROOT, unlinkedWarning, xcodebuildSettings } from "@warmbuild/xcode/flags";
import { login, tenantQuestion } from "@warmbuild/auth/login";
import { exitProcess, isAlive, sendSignal, setExitCode } from "@warmbuild/core/process-signals";
import { defaultRoots } from "@warmbuild/xcode/derived-data";
import { collect } from "@warmbuild/report/report";
import { HISTORY_JOBS, readHistory } from "@warmbuild/report/report-history";
import { environmentNotice, type History, markdown } from "@warmbuild/report/report-summary";
import { selfCommand } from "@warmbuild/core/program";
import type { ProfileChoice } from "@warmbuild/dev/shell-profile";
import { runInTerminal, spawnDetached } from "@warmbuild/core/run-command";
import {
  buildLogCounts,
  countedLookups,
  runLookups,
  type RunLookups,
  runSummaryLine,
} from "@warmbuild/report/run-summary";
import { runEnvironment } from "@warmbuild/core/run-environment";
import { estimatedSavedMs } from "@warmbuild/core/saved-line";
import { testsCommand } from "@warmbuild/selection/command";
import { githubRepository } from "@warmbuild/selection/git";
import { gcCommand } from "@warmbuild/dev/gc-command";
import { selftest } from "@warmbuild/cas/selftest";
import type { StatName } from "@warmbuild/cas/stats";
import { DEFAULT_URL, DEFAULT_WEB } from "@warmbuild/core/service-urls";
import { supervise } from "@warmbuild/dev/supervisor";
import { layer as terminalOutput, Output } from "@warmbuild/core/terminal-output";
import { devInit, teamMessage, webUrl } from "@warmbuild/dev/team-commands";
import { testCacheCommand } from "@warmbuild/testcache/test-cache-command";
import { restorePackages, savePackages } from "@warmbuild/cas/package-cache";
import { environmentTransport, Transport } from "@warmbuild/cas/transport";
import { typecheckCommand } from "@warmbuild/typecheck/command";
import { DEFAULT_XCRUN_BUDGET, Xcrun } from "@warmbuild/xcode/xcrun";
import { typecheckAnnotations } from "@warmbuild/typecheck/summary";
import { VERSION } from "@warmbuild/core/version";

export { DEFAULT_URL, DEFAULT_WEB };

// The server (grpc-js, the protos, the local tier) loads only for the commands that run one, so
// every other command starts without it.
const serve = (...args: Parameters<typeof import("@warmbuild/cas/server").serve>) =>
  Effect.flatMap(
    Effect.promise(() => import("@warmbuild/cas/server")),
    (server) => server.serve(...args),
  );

// ---- Shared flags

// The CI job's server lives here unless the Action says otherwise.
const ciHome = join(tmpdir(), "warmbuild");

const socket = Flag.String("socket").pipe(
  Flag.withDescription("Unix socket the server listens on"),
  Flag.withDefault(join(ciHome, "warmbuild.sock")),
);
const dir = Flag.String("dir").pipe(
  Flag.withDescription("Local tier directory"),
  Flag.withDefault(join(ciHome, "store")),
);
const url = Flag.String("url").pipe(
  Flag.withDescription("Cache API URL"),
  Flag.withFallbackConfig(Config.String("WARMBUILD_URL")),
  Flag.withDefault(DEFAULT_URL),
);
const stats = Flag.String("stats").pipe(
  Flag.withDescription("Write counters to this JSON file"),
  Flag.optional,
);
const pidFile = Flag.String("pid").pipe(
  Flag.withDescription("The supervisor's pid file; stop --pid reads it"),
  Flag.withDefault(join(ciHome, "warmbuild.pid")),
);
const log = Flag.String("log").pipe(
  Flag.withDescription("Append the server's log to this file"),
  Flag.withDefault(join(ciHome, "warmbuild.log")),
);
const slots = Flag.String("slots").pipe(
  Flag.withDescription(
    `Also listen on <dir>/0.sock … ${SLOTS - 1}.sock and count each one's lookups (a developer's ` +
      "Mac: one per worktree)",
  ),
  Flag.optional,
);
const readOnly = Flag.Boolean("read-only").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Never upload, even when the credential may write"),
);
const write = Flag.Boolean("write").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Also upload what this Mac compiles (needs a write token: warmbuild login --write)",
  ),
);
const maxSize = Flag.String("max-size").pipe(
  Flag.withDescription(
    "Size cap of the local tier, e.g. 20G or 512MiB; the least recently used files go first " +
      `(default ${formatBytes(DEFAULT_MAX_BYTES)}, or WARMBUILD_MAX_SIZE)`,
  ),
  Flag.optional,
);
const casPath = Flag.String("cas-path").pipe(
  Flag.withDescription("Xcode's local CAS (COMPILATION_CACHE_CAS_PATH)"),
  Flag.withDefault(join(ciHome, "cas")),
);
const workspace = Flag.String("workspace").pipe(
  Flag.withDescription("The checkout (default: the current directory)"),
  Flag.withDefault(process.cwd()),
);
const json = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON"));
const quiet = Flag.Boolean("quiet").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print only the one-line result"),
);

// ---- Shared steps

const exitWith = (code: number) => (code === EXIT_OK ? Effect.void : setExitCode(code));

const taggedSockets = (slotsDirectory: Option.Option<string>) =>
  Option.isSome(slotsDirectory) ? slotSockets(slotsDirectory.value) : undefined;

interface ServeFlags {
  readonly socket: string;
  readonly dir: string;
  readonly url: string;
  readonly stats: Option.Option<string>;
  readonly slots?: Option.Option<string>;
}

// The `serve` arguments a supervisor starts its server with.
const serveArgs = (flags: ServeFlags) => {
  const statsArgs = Option.isSome(flags.stats) ? ["--stats", flags.stats.value] : [];
  const slotArgs = flags.slots && Option.isSome(flags.slots) ? ["--slots", flags.slots.value] : [];
  return [
    "--socket",
    flags.socket,
    "--dir",
    flags.dir,
    "--url",
    flags.url,
    ...statsArgs,
    ...slotArgs,
  ];
};

// How long a server may take to answer after it was started.
const SERVER_POLL = Duration.millis(200);
const CI_SERVER_START_TIMEOUT = Duration.seconds(30);
const RUN_SERVER_START_TIMEOUT = Duration.seconds(15);

const serverAnswers = (socketPath: string) =>
  Effect.gen(function* () {
    if (!(yield* exists(socketPath))) return false;
    return yield* selftest(socketPath);
  });

const waitForServer = Effect.fn("waitForServer")(function* (
  socketPath: string,
  within: Duration.Duration,
) {
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(within);
  while ((yield* Clock.currentTimeMillis) < deadline) {
    if (yield* serverAnswers(socketPath)) return true;
    yield* Effect.sleep(SERVER_POLL);
  }
  return false;
});

// A yes/no question on the terminal; Enter means yes, a closed terminal no.
const askYesNo = (question: string) =>
  Effect.gen(function* () {
    const terminal = yield* Terminal.Terminal;
    yield* terminal.display(`${question} [Y/n] `);
    const answer = yield* terminal.readLine;
    return /^\s*(y|yes)?\s*$/i.test(answer);
  }).pipe(Effect.orElseSucceed(() => false));

// One of several accounts, by number or name; undefined for an empty or unknown answer.
const askTenant = (tenants: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const terminal = yield* Terminal.Terminal;
    const { style } = yield* Output;
    yield* terminal.display(tenantQuestion(tenants, style));
    const answer = (yield* terminal.readLine).trim();
    const byNumber = tenants[Number(answer) - 1];
    return byNumber ?? tenants.find((tenant) => tenant === answer);
  }).pipe(Effect.orElseSucceed(() => undefined));

// ---- serve, supervise, daemon: the server processes

const serveCommand = Command.make(
  "serve",
  { socket, dir, url, stats, readOnly, slots, maxSize },
  (flags) =>
    Effect.gen(function* () {
      const maxBytes = yield* maxBytesFrom([
        Option.getOrUndefined(flags.maxSize),
        yield* localTierMaxSize,
      ]);
      const options = {
        socket: flags.socket,
        dir: flags.dir,
        url: flags.url,
        statsFile: Option.getOrUndefined(flags.stats),
        readOnly: flags.readOnly,
        tagged: taggedSockets(flags.slots),
        maxBytes,
      };
      yield* serve(options, () => exitProcess(0));
    }).pipe(Effect.catchTag("InvalidSize", (error) => reportFailure(error.message))),
).pipe(Command.withDescription("Run the cache server in the foreground"));

const superviseCommand = Command.make(
  "supervise",
  { socket, dir, url, stats, pid: pidFile },
  (flags) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(flags.pid, String(process.pid));
      const code = yield* supervise(serveArgs(flags));
      yield* removeIfPresent(flags.pid);
      return yield* exitProcess(code);
    }).pipe(Effect.uninterruptible),
).pipe(Command.withDescription("Run the cache server and restart it when it crashes"));

const daemonCommand = Command.make("daemon", { url, write }, (flags) =>
  runDaemon({ url: flags.url, write: flags.write }).pipe(Effect.uninterruptible),
).pipe(
  Command.withDescription(
    "What the LaunchAgent runs: the supervised server and the xcconfig it keeps current",
  ),
);

const selftestCommand = Command.make("selftest", { socket }, (flags) =>
  Effect.gen(function* () {
    if (yield* selftest(flags.socket)) return yield* Console.log("ok");
    yield* Console.error(`warmbuild: no cache server answers on ${flags.socket}`);
    yield* setExitCode(EXIT_ERROR);
  }),
).pipe(
  Command.withDescription(
    "Ask the cache server on --socket for one lookup: print ok and exit 0 when it answers, else 1",
  ),
);

// ---- start and stop

interface CiServerFlags extends ServeFlags {
  readonly pid: string;
  readonly log: string;
}

// The GitHub Action's mode: one supervised server for the job, in the background.
const startCiServer = Effect.fn("startCiServer")(function* (flags: CiServerFlags) {
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  for (const file of [flags.socket, flags.dir, flags.pid, flags.log]) {
    yield* fileSystem.makeDirectory(paths.resolve(file, ".."), { recursive: true });
  }
  const supervisor = selfCommand(["supervise", ...serveArgs(flags), "--pid", flags.pid]);
  yield* spawnDetached(supervisor.command, supervisor.args, flags.log);
  if (yield* waitForServer(flags.socket, CI_SERVER_START_TIMEOUT)) return;
  yield* Console.error(`warmbuild: the server did not start in time; see ${flags.log}`);
  yield* setExitCode(EXIT_TIMEOUT);
});

// --add-to-profile and --no-modify-profile, as install.sh's --add-to-path and --no-modify-path.
interface ProfileFlags {
  readonly addToProfile: boolean;
  readonly noModifyProfile: boolean;
}

const profileChoice = (flags: ProfileFlags, interactive: boolean): ProfileChoice => {
  if (flags.noModifyProfile) return "print";
  if (flags.addToProfile) return "add";
  return interactive ? "ask" : "print";
};

const startOnThisMac = (flags: {
  readonly write: boolean;
  readonly addInclude: boolean;
  readonly addToProfile: boolean;
  readonly noModifyProfile: boolean;
  readonly noAgent: boolean;
  readonly quiet: boolean;
}) =>
  Effect.gen(function* () {
    const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
    const includeChoice = flags.addInclude ? "add" : interactive ? "ask" : "suggest";
    const terminal = yield* Terminal.Terminal;
    const code = yield* devStart({
      write: flags.write,
      agent: !flags.noAgent && process.platform === "darwin",
      quiet: flags.quiet,
      include: includeChoice,
      profile: profileChoice(flags, interactive),
      ask: (question) =>
        askYesNo(question).pipe(Effect.provideService(Terminal.Terminal, terminal)),
    });
    yield* exitWith(code);
  });

const addIncludeFlag = Flag.Boolean("add-include").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    'Add #include? "warmbuild.local.xcconfig" to this project\'s xcconfig (or project.yml) ' +
      "without asking: the project's own targets then need no XCODE_XCCONFIG_FILE (Swift " +
      "package targets still do)",
  ),
);
const addToProfileFlag = Flag.Boolean("add-to-profile").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Add export XCODE_XCCONFIG_FILE=… to the login shell's profile (~/.zshrc or " +
      "~/.bash_profile) without asking, so xcodebuild in new shells uses the cache",
  ),
);
const noModifyProfileFlag = Flag.Boolean("no-modify-profile").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Never edit the shell's profile; print the XCODE_XCCONFIG_FILE line"),
);
const noAgentFlag = Flag.Boolean("no-agent").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Run in the background without a LaunchAgent (not restarted after a reboot)",
  ),
);

// With --socket (the GitHub Action): one supervised server for the job. Without it (a developer's
// Mac): the LaunchAgent, the shared xcconfig and the link for this checkout.
const startCommand = Command.make(
  "start",
  {
    socket: Flag.String("socket").pipe(
      Flag.withDescription("Unix socket the server listens on (the Action's mode)"),
      Flag.optional,
    ),
    dir,
    url,
    stats,
    pid: pidFile,
    log,
    write,
    addInclude: addIncludeFlag,
    addToProfile: addToProfileFlag,
    noModifyProfile: noModifyProfileFlag,
    noAgent: noAgentFlag,
    quiet,
  },
  (flags) =>
    Effect.gen(function* () {
      if (Option.isNone(flags.socket)) return yield* startOnThisMac(flags);
      yield* startCiServer({ ...flags, socket: flags.socket.value });
    }),
).pipe(
  Command.withDescription(
    "Start the cache for local builds (in a checkout), or with --socket the supervised server " +
      "for a CI job",
  ),
);

// A CI job's server takes this long at most to flush its uploads (Server.ts) and exit.
const CI_SERVER_STOP_TIMEOUT = Duration.seconds(150);
const STOP_POLL = Duration.millis(250);

const readPid = (pidPath: string) =>
  readTextIfPresent(pidPath).pipe(Effect.map((text) => Number(text)));

// The supervisor removes its pid file when the server has flushed and exited. Waiting on the file
// rather than the pid also works when nobody reaps the exited process.
const stopCiServer = Effect.fn("stopCiServer")(function* (pidPath: string) {
  if (!(yield* exists(pidPath))) return;
  const pid = yield* readPid(pidPath);
  if (!(yield* sendSignal(pid, "SIGTERM"))) return;
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(CI_SERVER_STOP_TIMEOUT);
  while ((yield* Clock.currentTimeMillis) < deadline && (yield* exists(pidPath))) {
    if (!(yield* isAlive(pid))) return;
    yield* Effect.sleep(STOP_POLL);
  }
  if (!(yield* exists(pidPath))) return;
  yield* Console.error("warmbuild: the server has not finished its uploads; it is left running");
  yield* setExitCode(EXIT_TIMEOUT);
});

const stopCommand = Command.make(
  "stop",
  {
    pid: Flag.String("pid").pipe(
      Flag.withDescription("The server's pid file (the Action's mode)"),
      Flag.optional,
    ),
    quiet,
  },
  (flags) =>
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

// ---- flags and run: xcodebuild with the cache

// The settings of a build that maps `workspace` to SOURCE_ROOT, after linking it there. A failed
// link is reported, but the map stays: without it no compile of the checkout's sources hits CI.
const linkedSettings = (options: {
  readonly socket: string;
  readonly casPath: string;
  readonly workspace: string;
}) =>
  Effect.gen(function* () {
    const { settings, link } = yield* linkedBuildSettings(options);
    if (!link.linked) yield* Console.error(unlinkedWarning(link.reason));
    return settings;
  });

const flagsCommand = Command.make(
  "flags",
  {
    socket,
    casPath,
    workspace,
    link: Flag.Boolean("link").pipe(
      Flag.withDefault(false),
      Flag.withDescription(`Link ${SOURCE_ROOT} to the workspace and map it there`),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const options = {
        socket: flags.socket,
        casPath: flags.casPath,
        workspace: resolve(flags.workspace),
      };
      const settings = flags.link ? yield* linkedSettings(options) : xcodebuildSettings(options);
      yield* Console.log(settings.join("\n"));
    }),
).pipe(Command.withDescription("Print the xcodebuild settings, one per line"));

// The shell's codes: 127 for a program that could not start, 1 for one killed by a signal.
const NOT_STARTED_EXIT_CODE = 127;
const SIGNALLED_EXIT_CODE = 1;

const runWithSettings = (
  program: string,
  args: ReadonlyArray<string>,
  env: Record<string, string | undefined> = {},
) =>
  runInTerminal(program, args, env).pipe(
    Effect.catch((error) =>
      Effect.succeed(error.reason === "NotStarted" ? NOT_STARTED_EXIT_CODE : SIGNALLED_EXIT_CODE),
    ),
  );

// The settings for a build in this checkout, or none when the server did not come up.
const cacheSettings = (flags: { readonly socket: string; readonly casPath: string }) =>
  Effect.gen(function* () {
    // CI maps the repository root, so map the checkout, not the directory the build starts in.
    const checkout = (yield* gitCheckout(process.cwd())) ?? process.cwd();
    return yield* linkedSettings({
      socket: flags.socket,
      casPath: flags.casPath,
      workspace: checkout,
    });
  });

// The server exits the process once it has flushed (Server.ts); this only backs that up.
const SERVER_EXIT_BACKSTOP = Duration.seconds(150);

// `run` shares the terminal with the build: its server's routine lines (listening, flushing, the
// counters) stay out of it, and the one cache line after the build says how it went. Warnings
// still show, and --log-level debug or trace still shows everything.
const quietServer = <A, E, R>(server: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const asked = yield* References.MinimumLogLevel;
    const level = asked === "Info" ? "Warn" : asked;
    return yield* Effect.provideService(server, References.MinimumLogLevel, level);
  });

// The build's last line: what the cache saved, priced with this machine's cold builds (this one
// counts when it was cold). On stderr, so a formatter piped to xcodebuild's output keeps it.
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

// The build `run` started: its arguments, where and when it started, how long it took.
interface RunBuild {
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly startedAt: number;
  readonly durationMs: number;
}

// The server's lookups; when it was asked nothing, the build log's.
const lookupsOfBuild = (counters: Readonly<Record<StatName, number>>, build: RunBuild) =>
  Effect.gen(function* () {
    const summary = summarize(counters);
    const server = { hits: summary.hits, misses: summary.misses };
    if (server.hits + server.misses > 0) return runLookups(server, undefined);
    const fromLog = yield* buildLogCounts(build.args, build.cwd, build.startedAt);
    return runLookups(server, fromLog);
  });

// What the server runs once it flushed: the savings line, then the build's exit code.
const endRunBuild =
  (storeDir: string, runBuild: Ref.Ref<RunBuild>, exitWithBuild: Effect.Effect<never>) =>
  (counters: Readonly<Record<StatName, number>>) =>
    Effect.gen(function* () {
      const build = yield* Ref.get(runBuild);
      const lookups = yield* lookupsOfBuild(counters, build);
      yield* printSavings(storeDir, lookups, build.durationMs);
      return yield* exitWithBuild;
    });

const runCommand = Command.make(
  "run",
  {
    socket,
    dir,
    url,
    casPath,
    write,
    command: Argument.String("command").pipe(
      Argument.withDescription("The build to run, after --: xcodebuild and its arguments"),
      Argument.variadic(),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const [program, ...args] = flags.command;
      if (!program) {
        yield* Console.error("usage: warmbuild run -- xcodebuild …");
        return yield* setExitCode(EXIT_USAGE);
      }
      const buildFinished = yield* Deferred.make<void>();
      const buildExitCode = yield* Ref.make(0);
      const cwd = process.cwd();
      const runBuild = yield* Ref.make<RunBuild>({ args, cwd, startedAt: 0, durationMs: 0 });
      const exitWithBuild = Ref.get(buildExitCode).pipe(Effect.flatMap(exitProcess));
      const endBuild = endRunBuild(flags.dir, runBuild, exitWithBuild);
      const serverOptions = {
        socket: flags.socket,
        dir: flags.dir,
        url: flags.url,
        readOnly: !flags.write,
      };
      const server = serve(serverOptions, endBuild, Deferred.await(buildFinished));
      yield* Effect.forkChild(quietServer(server));
      const ready = yield* waitForServer(flags.socket, RUN_SERVER_START_TIMEOUT);
      if (!ready) {
        yield* Console.error("warmbuild: cache server did not start; building without the cache");
        return yield* exitProcess(yield* runWithSettings(program, args));
      }
      const settings = yield* cacheSettings(flags);
      const environment = runEnvironment(yield* xcodeXcconfigFile);
      if (environment.note) {
        const style = (yield* Output).errorStyle;
        yield* Console.error(`${style.dim("warmbuild:")} ${environment.note}`);
      }
      const startedAt = yield* Clock.currentTimeMillis;
      yield* Ref.set(buildExitCode, yield* runWithSettings(program, [...args, ...settings], environment.env));
      const durationMs = (yield* Clock.currentTimeMillis) - startedAt;
      yield* Ref.set(runBuild, { args, cwd, startedAt, durationMs });
      yield* Deferred.succeed(buildFinished, undefined);
      yield* Effect.sleep(SERVER_EXIT_BACKSTOP);
      return yield* exitWithBuild;
    }),
).pipe(Command.withDescription("Run a command (xcodebuild) with the cache"));

// ---- login

// A token that expires sooner than this is renewed by install.sh: `login --check` fails for it.
const TOKEN_RENEWAL_MARGIN_MS = 7 * 86_400_000;

// The GitHub repositories this Mac builds: this checkout's and every linked one's origin. Sent at
// login so a collaborator who is no member of the account gets read access to them.
const macRepositories = Effect.gen(function* () {
  const here = yield* gitCheckout(process.cwd());
  const linked = yield* readRepos(yield* currentDevPaths);
  const checkouts = [here, ...linked].filter((checkout) => checkout !== undefined);
  const repositories = yield* Effect.forEach(checkouts, githubRepository);
  return Arr.dedupe(repositories.filter((repository) => repository !== undefined));
});

const checkLogin = Effect.gen(function* () {
  const account = yield* readAccount();
  const now = yield* Clock.currentTimeMillis;
  const valid = account !== undefined && account.expiresAt > now + TOKEN_RENEWAL_MARGIN_MS;
  if (!valid) {
    yield* Console.log("Not signed in (or the token expires within a week).");
    return yield* setExitCode(EXIT_ERROR);
  }
  const until = new Date(account.expiresAt).toLocaleDateString();
  yield* Console.log(`Signed in to ${account.tenant} (token until ${until}).`);
});

const signIn = (flags: {
  readonly web: string;
  readonly tenant: Option.Option<string>;
  readonly write: boolean;
}) =>
  Effect.gen(function* () {
    const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
    const terminal = yield* Terminal.Terminal;
    const chooseTenant = (tenants: ReadonlyArray<string>) =>
      askTenant(tenants).pipe(Effect.provideService(Terminal.Terminal, terminal));
    yield* login({
      web: flags.web.replace(/\/$/, ""),
      tenant: Option.getOrUndefined(flags.tenant),
      write: flags.write,
      repositories: yield* macRepositories,
      ...(interactive ? { chooseTenant } : {}),
    });
  }).pipe(Effect.catch((error) => reportFailure(error.message)));

const loginCommand = Command.make(
  "login",
  {
    web: Flag.String("web").pipe(
      Flag.withDescription("Warmbuild web URL"),
      Flag.withFallbackConfig(Config.String("WARMBUILD_WEB")),
      Flag.withDefault(DEFAULT_WEB),
    ),
    tenant: Flag.String("tenant").pipe(
      Flag.withDescription("Account (GitHub user or organisation) when you belong to several"),
      Flag.optional,
    ),
    write: Flag.Boolean("write").pipe(
      Flag.withDefault(false),
      Flag.withDescription("A token that may also upload (account admins only)"),
    ),
    check: Flag.Boolean("check").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Only check: exit 0 when signed in with a token valid for another week, 1 otherwise " +
          "(install.sh signs in only then)",
      ),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      if (flags.check) return yield* checkLogin;
      yield* signIn(flags);
    }),
).pipe(
  Command.withDescription(
    "Sign in with GitHub and keep a read-only API token in the macOS Keychain",
  ),
);

// ---- ci-report: the Action's post step

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// Workflow commands take one line, with % escaped.
const workflowCommandText = (text: string) => text.replace(/%/g, "%25").replace(/\r?\n/g, " ");

const announceEnvironmentChange = (report: CiReport, history: History | null) =>
  Effect.gen(function* () {
    const notice = environmentNotice(report, history);
    if (!notice) return;
    const line = (yield* inGitHubActions)
      ? `::notice title=Warmbuild - environment changed::${workflowCommandText(notice)}`
      : `warmbuild: ${notice}`;
    yield* Console.log(line);
  });

// Sends the report; with crashes, also reads back the earlier runs with the same crash and the
// report's id, for the summary's links.
const uploadReport = (report: CiReport, cacheUrl: string) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    yield* transport.ciReport(report);
    yield* Console.log("warmbuild: CI report uploaded");
    if (!report.crashes?.length) return undefined;
    const uploaded: Uploaded = {
      insights: yield* transport.insights(undefined, HISTORY_JOBS),
      tenantId: yield* transport.tenantId,
      cacheUrl,
    };
    return uploaded;
  });

const appendLine = (file: string, text: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(file, `${text}\n`, { flag: "a" });
  });

interface CiReportFlags {
  readonly url: string;
  readonly workspace: string;
  readonly since: number;
  readonly stats: Option.Option<string>;
  readonly out: Option.Option<string>;
  readonly summary: Option.Option<string>;
  readonly upload: boolean;
  readonly budget: number;
}

const collectCiReport = Effect.fn("collectCiReport")(function* (flags: CiReportFlags) {
  const fileSystem = yield* FileSystem.FileSystem;
  const workspacePath = resolve(flags.workspace);
  const report = yield* collect({
    since: flags.since,
    workspace: workspacePath,
    roots: yield* defaultRoots(workspacePath),
    statsFile: Option.getOrUndefined(flags.stats),
  }).pipe(Effect.provide(Xcrun.layer(Duration.seconds(Math.max(0, flags.budget)))));
  const builds = plural(report.builds.length, "build log");
  const tests = plural(report.tests.length, "result bundle");
  yield* Console.log(`warmbuild: CI report from ${builds} and ${tests}`);
  for (const problem of report.problems) yield* Console.log(`warmbuild: not read: ${problem}`);
  if (Option.isSome(flags.out))
    yield* fileSystem.writeFileString(flags.out.value, JSON.stringify(report));

  const transport = environmentTransport(flags.url);
  const shouldUpload = flags.upload && report.builds.length + report.tests.length > 0;
  const history = shouldUpload ? yield* readHistory(report).pipe(Effect.provide(transport)) : null;

  if (yield* inGitHubActions) {
    for (const annotation of typecheckAnnotations(report)) yield* Console.log(annotation);
  }
  yield* announceEnvironmentChange(report, history);
  const summaryFile = Option.getOrUndefined(flags.summary);
  if (summaryFile) yield* appendLine(summaryFile, markdown(report, undefined, history));
  for (const line of crashLog(report, yield* githubActionsSet)) yield* Console.log(line);

  const uploaded = shouldUpload
    ? yield* uploadReport(report, flags.url).pipe(
        Effect.provide(transport),
        Effect.catch((error) =>
          Console.log(
            `warmbuild: CI report not uploaded or crash history not read: ${error.message}`,
          ).pipe(Effect.as(undefined)),
        ),
      )
    : undefined;
  if (summaryFile && report.crashes?.length) {
    const repository = (yield* githubRepositoryVariable) ?? "";
    yield* appendLine(summaryFile, crashSummary(report, repository, uploaded));
  }
});

const collectCommand = Command.make(
  "ci-report",
  {
    url,
    workspace,
    since: Flag.Finite("since").pipe(
      Flag.withDescription("Only builds and tests after this time (Unix ms)"),
      Flag.withDefault(0),
    ),
    stats,
    out: Flag.String("out").pipe(Flag.withDescription("Write the report JSON here"), Flag.optional),
    summary: Flag.String("summary").pipe(
      Flag.withDescription("Append the Markdown summary to this file"),
      Flag.optional,
    ),
    upload: Flag.Boolean("upload").pipe(
      Flag.withDescription("Send the report to Warmbuild"),
      Flag.withDefault(false),
    ),
    budget: Flag.Finite("budget").pipe(
      Flag.withDescription(
        "Seconds the result bundles may take to read in total (xcresulttool); what does not fit " +
          "is skipped and named",
      ),
      Flag.withDefault(Duration.toSeconds(DEFAULT_XCRUN_BUDGET)),
    ),
  },
  collectCiReport,
).pipe(
  Command.withDescription("Collect where the job's time went from Xcode's logs and result bundles"),
);

// ---- The developer's Mac: status, doctor, update, init, invite, link

const statusCommand = Command.make("status", { json }, (flags) =>
  devStatus({ json: flags.json }).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    "Is the cache running, who is signed in, and hits, misses and MB of the last build",
  ),
);

// A busy Mac can take minutes to start node, the server and the first scan (as for start).
const DEFAULT_WAIT_SECONDS = 15 * 60;

const waitCommand = Command.make(
  "wait",
  {
    timeout: Flag.Int("timeout").pipe(
      Flag.withDescription(
        `Seconds to wait at most (default ${DEFAULT_WAIT_SECONDS}); then exit ${EXIT_TIMEOUT}`,
      ),
      Flag.withDefault(DEFAULT_WAIT_SECONDS),
    ),
  },
  (flags) => devWait(Math.max(0, flags.timeout) * 1000).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    `Block until the cache serves builds: exit 0 when it does, ${EXIT_TIMEOUT} on --timeout, 1 ` +
      "when it is off (warmbuild wait && xcodebuild …)",
  ),
);

const doctorCommand = Command.make(
  "doctor",
  {
    json,
    offline: Flag.Boolean("offline").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Only the checks on this Mac (not CI's last fill or the latest release)",
      ),
    ),
  },
  (flags) => devDoctor({ json: flags.json, offline: flags.offline }).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    "Why builds miss: the server, sign-in, the xcconfig, DerivedData under /tmp, Xcode and CI's " +
      "last fill, each with its fix",
  ),
);

const updateCommand = Command.make("update", {}, () =>
  devUpdate().pipe(Effect.catch((error) => reportFailure(error.message))),
).pipe(
  Command.withDescription(
    "Install the latest release now (checked against its SHA-256); the cache restarts on it " +
      "between builds. The daemon does this daily unless ~/.warmbuild/config.json has " +
      '"autoUpdate": false',
  ),
);

const directoryArgument = Argument.String("dir").pipe(
  Argument.withDescription("A directory in the repository (default: the current one)"),
  Argument.withDefault("."),
);

const initCommand = Command.make("init", { dir: directoryArgument }, (flags) =>
  Effect.gen(function* () {
    const paths = yield* currentDevPaths;
    return yield* exitWith(yield* devInit({ dir: flags.dir, paths }));
  }),
).pipe(
  Command.withDescription(
    "Once per repository, by its owner: commit an optional include (the cache on Macs with " +
      "Warmbuild) and a build step that, on Macs without it, prints one warning with the " +
      "install line",
  ),
);

const inviteCommand = Command.make("invite", {}, () =>
  Effect.flatMap(webUrl, (web) => Console.log(teamMessage(web))),
).pipe(
  Command.withDescription("Print a message for the team chat: the install line and what it does"),
);

const linkCommand = Command.make("link", { dir: directoryArgument }, (flags) =>
  devLink(flags.dir).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    `Point ${SOURCE_ROOT} at this checkout (for #filePath and the debugger) and map its worktrees`,
  ),
);

const restorePackagesCommand = Command.make("restore", { url, workspace }, (flags) =>
  restorePackages(resolve(flags.workspace), flags.url),
).pipe(Command.withDescription("Put the saved SourcePackages back before xcodebuild resolves"));

const savePackagesCommand = Command.make(
  "save",
  {
    url,
    workspace,
    since: Flag.Finite("since").pipe(
      Flag.withDescription("When the job started (Unix ms): only packages resolved after it"),
    ),
  },
  (flags) => savePackages(resolve(flags.workspace), flags.url, flags.since),
).pipe(Command.withDescription("Save the SourcePackages this job resolved, once per set of pins"));

const packagesCommand = Command.make("packages").pipe(
  Command.withDescription("The Swift packages a fresh CI runner would resolve again"),
  Command.withSubcommands([restorePackagesCommand, savePackagesCommand]),
);

const root = Command.make("warmbuild").pipe(
  Command.withDescription("Warmbuild: a remote compilation cache for Xcode"),
  Command.withSubcommands([
    loginCommand,
    startCommand,
    stopCommand,
    statusCommand,
    waitCommand,
    doctorCommand,
    gcCommand,
    updateCommand,
    initCommand,
    inviteCommand,
    linkCommand,
    runCommand,
    collectCommand,
    ...analyticsCommands,
    testsCommand,
    testCacheCommand,
    packagesCommand,
    typecheckCommand,
    flagsCommand,
    daemonCommand,
    serveCommand,
    superviseCommand,
    selftestCommand,
  ]),
);

root.pipe(
  Command.run({ version: VERSION }),
  Effect.catchIf(isShowHelp, (help) => exitWith(helpExitCode(help))),
  Effect.provide([SecretStore.layer, FetchHttpClient.layer, terminalOutput]),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
