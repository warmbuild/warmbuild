import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devDoctor, devLink, devStart, devStatus, devStop, devUpdate, runDaemon } from "./DevCommands.ts";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Deferred, Effect, Layer, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { devPaths, gitCheckout, readRepos, SLOTS, slotSockets } from "./Dev.ts";
import { githubRepository } from "./selection/Git.ts";
import { linkSourceRoot, SOURCE_ROOT, xcodebuildSettings } from "./Flags.ts";
import { login } from "./Login.ts";
import { collect, DEFAULT_BUDGET_MS, defaultRoots, environmentNotice, markdown, type History } from "./Report.ts";
import { crashLog, crashSummary, type Uploaded } from "./crash/Summary.ts";
import { CredentialSource, httpTransport, Transport } from "./Transport.ts";
import { selftest } from "./Selftest.ts";
import { testsCommand } from "./selection/command.ts";
import { testCacheCommand } from "./testcache/command.ts";
import { typecheckCommand } from "./typecheck/command.ts";
import { typecheckAnnotations } from "./typecheck/Summary.ts";
import { analyticsCommands } from "./AnalyticsCommands.ts";
import { serve } from "./Server.ts";
import { VERSION } from "./Version.ts";
import { readAccount } from "./Credentials.ts";
import { supervise } from "./Supervisor.ts";
import { DEFAULT_WEB, devInit, teamMessage } from "./TeamCommands.ts";

export const DEFAULT_URL = "https://warmbuild-cache-dev.mikitahimpel.com";
export { DEFAULT_WEB };

const home = join(tmpdir(), "warmbuild");
const socket = Flag.String("socket").pipe(Flag.withDescription("Unix socket the server listens on"), Flag.withDefault(join(home, "warmbuild.sock")));
const dir = Flag.String("dir").pipe(Flag.withDescription("Local tier directory"), Flag.withDefault(join(home, "store")));
const url = Flag.String("url").pipe(
  Flag.withDescription("Cache API URL"),
  Flag.withDefault(process.env.WARMBUILD_URL ?? DEFAULT_URL),
);
const stats = Flag.String("stats").pipe(Flag.withDescription("Write counters to this JSON file"), Flag.optional);
const pidFile = Flag.String("pid").pipe(Flag.withDefault(join(home, "warmbuild.pid")));
const log = Flag.String("log").pipe(Flag.withDefault(join(home, "warmbuild.log")));

const slots = Flag.String("slots").pipe(Flag.withDescription(`Also listen on <dir>/0.sock … ${SLOTS - 1}.sock and count each one's lookups (a developer's Mac: one per worktree)`), Flag.optional);
const taggedOf = (dir: Option.Option<string>) => (Option.isSome(dir) ? slotSockets(dir.value) : undefined);

const readOnly = Flag.Boolean("read-only").pipe(Flag.withDefault(false), Flag.withDescription("Never upload, even when the credential may write"));

const serveArgs = (o: { socket: string; dir: string; url: string; stats: Option.Option<string>; slots?: Option.Option<string> }) => [
  "--socket",
  o.socket,
  "--dir",
  o.dir,
  "--url",
  o.url,
  ...(Option.isSome(o.stats) ? ["--stats", o.stats.value] : []),
  ...(o.slots && Option.isSome(o.slots) ? ["--slots", o.slots.value] : []),
];

const serveCommand = Command.make("serve", { socket, dir, url, stats, readOnly, slots }, (o) =>
  serve(
    { socket: o.socket, dir: o.dir, url: o.url, statsFile: Option.getOrUndefined(o.stats), readOnly: o.readOnly, tagged: taggedOf(o.slots) },
    Effect.sync(() => process.exit(0)),
  ),
).pipe(Command.withDescription("Run the cache server in the foreground"));

const superviseCommand = Command.make("supervise", { socket, dir, url, stats, pid: pidFile }, (o) =>
  Effect.promise(async () => {
    writeFileSync(o.pid, String(process.pid));
    const code = await supervise(serveArgs(o));
    rmSync(o.pid, { force: true });
    process.exit(code);
  }).pipe(Effect.uninterruptible),
).pipe(Command.withDescription("Run the cache server and restart it when it crashes"));

const waitForServer = async (sock: string, ms: number) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (existsSync(sock) && (await selftest(sock))) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

// A yes/no question on the terminal; Enter means yes.
const askYesNo = (question: string) =>
  new Promise<boolean>((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${question} [Y/n] `, (answer) => {
      rl.close();
      done(/^\s*(y|yes)?\s*$/i.test(answer));
    });
    rl.on("close", () => done(false));
  });

const write = Flag.Boolean("write").pipe(Flag.withDefault(false), Flag.withDescription("Also upload what this Mac compiles (needs a write token: warmbuild login --write)"));

// With --socket (the GitHub Action): one supervised server for the job. Without it (a developer's
// Mac): the LaunchAgent, the shared xcconfig and the link for this checkout.
const startCommand = Command.make(
  "start",
  {
    socket: Flag.String("socket").pipe(Flag.withDescription("Unix socket the server listens on (the Action's mode)"), Flag.optional),
    dir,
    url,
    stats,
    pid: pidFile,
    log,
    write,
    addInclude: Flag.Boolean("add-include").pipe(
      Flag.withDefault(false),
      Flag.withDescription('Add #include? "warmbuild.local.xcconfig" to this project\'s xcconfig (or project.yml) without asking: the project\'s own targets then need no XCODE_XCCONFIG_FILE (Swift package targets still do)'),
    ),
    noAgent: Flag.Boolean("no-agent").pipe(Flag.withDefault(false), Flag.withDescription("Run in the background without a LaunchAgent (not restarted after a reboot)")),
  },
  (options) =>
  Effect.gen(function* () {
    if (Option.isNone(options.socket)) {
      const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
      const code = yield* Effect.promise(() =>
        devStart({
          write: options.write,
          agent: !options.noAgent && process.platform === "darwin",
          print: (l) => console.log(l),
          include: options.addInclude ? "add" : interactive ? "ask" : "suggest",
          ask: askYesNo,
        }),
      );
      if (code !== 0) process.exitCode = code;
      return;
    }
    const o = { ...options, socket: options.socket.value };
    const ok = yield* Effect.promise(async () => {
      for (const p of [o.socket, o.dir, o.pid, o.log]) mkdirSync(resolve(p, ".."), { recursive: true });
      const out = openSync(o.log, "a");
      const child = spawn(
        process.execPath,
        [...process.execArgv, process.argv[1]!, "supervise", ...serveArgs(o), "--pid", o.pid],
        { detached: true, stdio: ["ignore", out, out], env: process.env },
      );
      child.unref();
      closeSync(out);
      return waitForServer(o.socket, 30_000);
    });
    if (!ok) {
      yield* Console.error(`warmbuild: the server did not start; see ${o.log}`);
      process.exitCode = 1;
    }
  }),
).pipe(Command.withDescription("Start the cache for local builds (in a checkout), or with --socket the supervised server for a CI job"));

const stopCommand = Command.make("stop", { pid: Flag.String("pid").pipe(Flag.withDescription("The server's pid file (the Action's mode)"), Flag.optional) }, (options) =>
  Effect.promise(async () => {
    if (Option.isNone(options.pid)) return devStop({ print: (l) => console.log(l) });
    const o = { pid: options.pid.value };
    if (!existsSync(o.pid)) return;
    const pid = Number(readFileSync(o.pid, "utf8"));
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
    // The supervisor removes its pid file when the server has flushed and exited. Waiting on the
    // file rather than the pid also works when nobody reaps the exited process.
    const deadline = Date.now() + 150_000;
    while (Date.now() < deadline && existsSync(o.pid)) {
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }),
).pipe(Command.withDescription("Stop the cache (local builds then run without it), or with --pid a CI job's server after its uploads finish"));

const casPath = Flag.String("cas-path").pipe(Flag.withDefault(join(home, "cas")));
const workspace = Flag.String("workspace").pipe(Flag.withDefault(process.cwd()));

// Links SOURCE_ROOT to the workspace and returns the root to map it to; on failure the workspace
// keeps its own path.
const sourceRootFor = (workspace: string) =>
  Effect.gen(function* () {
    const link = linkSourceRoot(workspace);
    if (link.linked) return SOURCE_ROOT;
    yield* Console.error(`warmbuild: could not link ${SOURCE_ROOT} (${link.reason}); cache keys will depend on the checkout path`);
    return undefined;
  });

const flagsCommand = Command.make(
  "flags",
  { socket, casPath, workspace, link: Flag.Boolean("link").pipe(Flag.withDescription(`Link ${SOURCE_ROOT} to the workspace and map it there`)) },
  (o) =>
    Effect.gen(function* () {
      const ws = resolve(o.workspace);
      const sourceRoot = o.link ? yield* sourceRootFor(ws) : undefined;
      yield* Console.log(xcodebuildSettings({ socket: o.socket, casPath: o.casPath, workspace: ws, sourceRoot }).join("\n"));
    }),
).pipe(Command.withDescription("Print the xcodebuild settings, one per line"));

const selftestCommand = Command.make("selftest", { socket }, (o) =>
  Effect.promise(() => selftest(o.socket)).pipe(
    Effect.flatMap((ok) => (ok ? Console.log("ok") : Effect.sync(() => (process.exitCode = 1)))),
  ),
);

const runCommand = Command.make(
  "run",
  { socket, dir, url, casPath, write, command: Argument.String("command").pipe(Argument.variadic()) },
  (o) =>
    Effect.gen(function* () {
      const [program, ...args] = o.command;
      if (!program) return yield* Console.error("usage: warmbuild run -- xcodebuild …");
      const finished = yield* Deferred.make<void>();
      let code = 0;
      yield* Effect.forkChild(
        serve({ socket: o.socket, dir: o.dir, url: o.url, readOnly: !o.write }, Effect.sync(() => process.exit(code)), Deferred.await(finished)),
      );
      const ready = yield* Effect.promise(() => waitForServer(o.socket, 15_000));
      // CI maps the repository root, so map the checkout, not the directory the build starts in.
      const checkout = gitCheckout(process.cwd()) ?? process.cwd();
      const sourceRoot = ready ? yield* sourceRootFor(checkout) : undefined;
      const settings = ready ? xcodebuildSettings({ socket: o.socket, casPath: o.casPath, workspace: checkout, sourceRoot }) : [];
      if (!ready) yield* Console.error("warmbuild: cache server did not start; building without the cache");
      code = yield* Effect.promise(
        () =>
          new Promise<number>((done) => {
            const child = spawn(program, [...args, ...settings], { stdio: "inherit" });
            child.on("exit", (c) => done(c ?? 1));
            child.on("error", () => done(127));
          }),
      );
      if (!ready) return process.exit(code);
      yield* Deferred.succeed(finished, undefined);
      // The server exits the process once it has flushed; this only backs that up.
      yield* Effect.sleep("150 seconds");
      process.exit(code);
    }),
).pipe(Command.withDescription("Run a command (xcodebuild) with the cache"));

// The GitHub repositories this Mac builds: this checkout's and every linked one's origin. Sent at
// login so a collaborator who is no member of the account gets read access to them.
const macRepositories = () => {
  const checkouts = [gitCheckout(process.cwd()), ...readRepos(devPaths())].filter((c): c is string => c !== undefined);
  return [...new Set(checkouts.map((c) => githubRepository(c)).filter((r): r is string => r !== undefined))];
};

const loginCommand = Command.make(
  "login",
  {
    web: Flag.String("web").pipe(Flag.withDescription("Warmbuild web URL"), Flag.withDefault(process.env.WARMBUILD_WEB ?? DEFAULT_WEB)),
    tenant: Flag.String("tenant").pipe(Flag.withDescription("Account (GitHub user or organisation) when you belong to several"), Flag.optional),
    write: Flag.Boolean("write").pipe(Flag.withDefault(false), Flag.withDescription("A token that may also upload (account admins only)")),
    check: Flag.Boolean("check").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Only check: exit 0 when signed in with a token valid for another week, 1 otherwise (install.sh signs in only then)"),
    ),
  },
  (o) =>
    o.check
      ? Effect.sync(() => {
          const account = readAccount();
          const valid = account !== undefined && account.expiresAt > Date.now() + 7 * 86_400_000;
          console.log(valid ? `Signed in to ${account.tenant} (token until ${new Date(account.expiresAt).toLocaleDateString()}).` : "Not signed in (or the token expires within a week).");
          if (!valid) process.exitCode = 1;
        })
      : Effect.tryPromise(() =>
          login({ web: o.web.replace(/\/$/, ""), tenant: Option.getOrUndefined(o.tenant), write: o.write, repositories: macRepositories(), print: (l) => console.log(l) }),
        ).pipe(
      Effect.catch((e) => Console.error(`warmbuild: ${e.cause instanceof Error ? e.cause.message : String(e.cause)}`).pipe(Effect.andThen(Effect.sync(() => (process.exitCode = 1))))),
    ),
).pipe(Command.withDescription("Sign in with GitHub and keep a read-only API token in the macOS Keychain"));

// The Action's post step: collect this job's report from Xcode's logs (`report` reads them back).
const collectCommand = Command.make(
  "ci-report",
  {
    url,
    workspace,
    since: Flag.Finite("since").pipe(Flag.withDescription("Only builds and tests after this time (Unix ms)"), Flag.withDefault(0)),
    stats,
    out: Flag.String("out").pipe(Flag.withDescription("Write the report JSON here"), Flag.optional),
    summary: Flag.String("summary").pipe(Flag.withDescription("Append the Markdown summary to this file"), Flag.optional),
    upload: Flag.Boolean("upload").pipe(Flag.withDescription("Send the report to Warmbuild"), Flag.withDefault(false)),
    budget: Flag.Finite("budget").pipe(
      Flag.withDescription("Seconds the result bundles may take to read in total (xcresulttool); what does not fit is skipped and named"),
      Flag.withDefault(DEFAULT_BUDGET_MS / 1000),
    ),
  },
  (o) =>
    Effect.gen(function* () {
      const ws = resolve(o.workspace);
      const report = collect({
        since: o.since,
        workspace: ws,
        roots: defaultRoots(process.env, ws),
        statsFile: Option.getOrUndefined(o.stats),
        budgetMs: Math.max(0, o.budget) * 1000,
      });
      const builds = report.builds.length;
      const tests = report.tests.length;
      yield* Console.log(`warmbuild: CI report from ${builds} build log${builds === 1 ? "" : "s"} and ${tests} result bundle${tests === 1 ? "" : "s"}`);
      for (const p of report.problems) yield* Console.log(`warmbuild: not read: ${p}`);
      if (Option.isSome(o.out)) writeFileSync(o.out.value, JSON.stringify(report));
      const transport = httpTransport(o.url).pipe(Layer.provide(CredentialSource.fromEnv));
      // Earlier jobs of this repository, asked before this one is stored: the type-check times of the
      // same functions unchanged, and what the jobs ran on.
      const wantsHistory = o.upload && builds + tests > 0;
      const history: History | null = wantsHistory
        ? yield* Effect.gen(function* () {
            const insights = yield* (yield* Transport).insights(undefined, 60);
            return { typecheckBaselines: insights.typecheck?.baselines ?? [], environment: insights.environment ?? null };
          }).pipe(
            Effect.provide(transport),
            Effect.timeout("20 seconds"),
            Effect.catch((e) => Console.log(`warmbuild: no earlier jobs to compare with (${"message" in e ? e.message : String(e)})`).pipe(Effect.as(null))),
          )
        : null;
      if (process.env.GITHUB_ACTIONS === "true") for (const a of typecheckAnnotations(report)) yield* Console.log(a);
      const notice = environmentNotice(report, history);
      if (notice) yield* Console.log(process.env.GITHUB_ACTIONS === "true" ? `::notice title=Warmbuild - environment changed::${notice.replace(/%/g, "%25").replace(/\r?\n/g, " ")}` : `warmbuild: ${notice}`);
      const summaryFile = Option.getOrUndefined(o.summary);
      if (summaryFile) appendFileSync(summaryFile, `${markdown(report, undefined, history)}\n`);
      for (const l of crashLog(report, !!process.env.GITHUB_ACTIONS)) yield* Console.log(l);
      let uploaded: Uploaded | undefined;
      if (o.upload && builds + tests > 0) {
        yield* Effect.gen(function* () {
          const t = yield* Transport;
          yield* t.ciReport(report);
          yield* Console.log("warmbuild: CI report uploaded");
          // With crashes: the earlier runs with the same crash, and the report's id for the link.
          if (report.crashes?.length) {
            uploaded = { insights: yield* t.insights(undefined, 60), tenantId: yield* t.tenantId, cacheUrl: o.url };
          }
        }).pipe(
          Effect.provide(transport),
          Effect.catch((e) => Console.log(`warmbuild: CI report not uploaded or crash history not read: ${e.message}`)),
        );
      }
      if (summaryFile && report.crashes?.length) appendFileSync(summaryFile, `${crashSummary(report, process.env.GITHUB_REPOSITORY ?? "", uploaded)}\n`);
    }),
).pipe(Command.withDescription("Collect where the job's time went from Xcode's logs and result bundles"));

const daemonCommand = Command.make("daemon", { url, write }, (o) =>
  Effect.promise(() => runDaemon({ url: o.url, write: o.write })).pipe(Effect.uninterruptible),
).pipe(Command.withDescription("What the LaunchAgent runs: the supervised server and the xcconfig it keeps current"));

const statusCommand = Command.make("status", { json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON")) }, (o) =>
  Effect.promise(async () => {
    const code = await devStatus({ json: o.json, print: (l) => console.log(l) });
    if (code !== 0) process.exitCode = code;
  }),
).pipe(Command.withDescription("Is the cache running, who is signed in, and hits, misses and MB of the last build"));

const doctorCommand = Command.make(
  "doctor",
  {
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON")),
    offline: Flag.Boolean("offline").pipe(Flag.withDefault(false), Flag.withDescription("Only the checks on this Mac (not CI's last fill or the latest release)")),
  },
  (o) =>
    Effect.promise(async () => {
      const code = await devDoctor({ json: o.json, offline: o.offline, print: (l) => console.log(l) });
      if (code !== 0) process.exitCode = code;
    }),
).pipe(Command.withDescription("Why builds miss: the server, sign-in, the xcconfig, DerivedData under /tmp, Xcode and CI's last fill, each with its fix"));

const updateCommand = Command.make("update", {}, () =>
  Effect.tryPromise(() => devUpdate({ print: (l) => console.log(l) })).pipe(
    Effect.catch((e) => Console.error(`warmbuild: ${e.cause instanceof Error ? e.cause.message : String(e.cause)}`).pipe(Effect.andThen(Effect.sync(() => (process.exitCode = 1))))),
  ),
).pipe(Command.withDescription('Install the latest release now (checked against its SHA-256); the cache restarts on it between builds. The daemon does this daily unless ~/.warmbuild/config.json has "autoUpdate": false'));

const initCommand = Command.make("init", { dir: Argument.String("dir").pipe(Argument.withDefault(".")) }, (o) =>
  Effect.sync(() => {
    const code = devInit({ dir: o.dir, paths: devPaths(), print: (l) => console.log(l) });
    if (code !== 0) process.exitCode = code;
  }),
).pipe(
  Command.withDescription(
    "Once per repository, by its owner: commit an optional include (the cache on Macs with Warmbuild) and a build step that, on Macs without it, prints one warning with the install line",
  ),
);

const inviteCommand = Command.make("invite", {}, () => Console.log(teamMessage())).pipe(
  Command.withDescription("Print a message for the team chat: the install line and what it does"),
);

const linkCommand = Command.make("link", { dir: Argument.String("dir").pipe(Argument.withDefault(".")) }, (o) =>
  Effect.sync(() => {
    const code = devLink({ dir: o.dir, print: (l) => console.log(l) });
    if (code !== 0) process.exitCode = code;
  }),
).pipe(Command.withDescription(`Point ${SOURCE_ROOT} at this checkout (for #filePath and the debugger) and map its worktrees`));

const root = Command.make("warmbuild").pipe(
  Command.withDescription("Warmbuild: a remote compilation cache for Xcode"),
  Command.withSubcommands([
    loginCommand,
    startCommand,
    stopCommand,
    statusCommand,
    doctorCommand,
    updateCommand,
    initCommand,
    inviteCommand,
    linkCommand,
    runCommand,
    collectCommand,
    ...analyticsCommands,
    testsCommand,
    testCacheCommand,
    typecheckCommand,
    flagsCommand,
    daemonCommand,
    serveCommand,
    superviseCommand,
    selftestCommand,
  ]),
);

root.pipe(Command.run({ version: VERSION }), Effect.provide(NodeServices.layer), NodeRuntime.runMain);
