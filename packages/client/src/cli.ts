import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Deferred, Effect, Layer, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { linkSourceRoot, SOURCE_ROOT, xcodebuildSettings } from "./Flags.ts";
import { login } from "./Login.ts";
import { collect, defaultRoots, markdown } from "./Report.ts";
import { CredentialSource, httpTransport, Transport } from "./Transport.ts";
import { selftest } from "./Selftest.ts";
import { serve } from "./Server.ts";
import { supervise } from "./Supervisor.ts";

export const DEFAULT_URL = "https://warmbuild-cache-dev.mikitahimpel.com";
export const DEFAULT_WEB = "https://warmbuild-dev.mikitahimpel.com";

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

const serveArgs = (o: { socket: string; dir: string; url: string; stats: Option.Option<string> }) => [
  "--socket",
  o.socket,
  "--dir",
  o.dir,
  "--url",
  o.url,
  ...(Option.isSome(o.stats) ? ["--stats", o.stats.value] : []),
];

const serveCommand = Command.make("serve", { socket, dir, url, stats }, (o) =>
  serve(
    { socket: o.socket, dir: o.dir, url: o.url, statsFile: Option.getOrUndefined(o.stats) },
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

const startCommand = Command.make("start", { socket, dir, url, stats, pid: pidFile, log }, (o) =>
  Effect.gen(function* () {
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
).pipe(Command.withDescription("Start the supervised server in the background and wait until it answers"));

const stopCommand = Command.make("stop", { pid: pidFile }, (o) =>
  Effect.promise(async () => {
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
).pipe(Command.withDescription("Stop the server after its uploads finish"));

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
  { socket, dir, url, casPath, command: Argument.String("command").pipe(Argument.variadic()) },
  (o) =>
    Effect.gen(function* () {
      const [program, ...args] = o.command;
      if (!program) return yield* Console.error("usage: warmbuild run -- xcodebuild …");
      const finished = yield* Deferred.make<void>();
      let code = 0;
      yield* Effect.forkChild(
        serve({ socket: o.socket, dir: o.dir, url: o.url }, Effect.sync(() => process.exit(code)), Deferred.await(finished)),
      );
      const ready = yield* Effect.promise(() => waitForServer(o.socket, 15_000));
      const sourceRoot = ready ? yield* sourceRootFor(process.cwd()) : undefined;
      const settings = ready ? xcodebuildSettings({ socket: o.socket, casPath: o.casPath, workspace: process.cwd(), sourceRoot }) : [];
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

const loginCommand = Command.make(
  "login",
  {
    web: Flag.String("web").pipe(Flag.withDescription("Warmbuild web URL"), Flag.withDefault(process.env.WARMBUILD_WEB ?? DEFAULT_WEB)),
    tenant: Flag.String("tenant").pipe(Flag.withDescription("Account (GitHub user or organisation) when you belong to several"), Flag.optional),
  },
  (o) =>
    Effect.tryPromise(() => login({ web: o.web.replace(/\/$/, ""), tenant: Option.getOrUndefined(o.tenant), print: (l) => console.log(l) })).pipe(
      Effect.catch((e) => Console.error(`warmbuild: ${e.cause instanceof Error ? e.cause.message : String(e.cause)}`).pipe(Effect.andThen(Effect.sync(() => (process.exitCode = 1))))),
    ),
).pipe(Command.withDescription("Sign in with GitHub and store a read-only API token for this Mac"));

const reportCommand = Command.make(
  "report",
  {
    url,
    workspace,
    since: Flag.Finite("since").pipe(Flag.withDescription("Only builds and tests after this time (Unix ms)"), Flag.withDefault(0)),
    stats,
    out: Flag.String("out").pipe(Flag.withDescription("Write the report JSON here"), Flag.optional),
    summary: Flag.String("summary").pipe(Flag.withDescription("Append the Markdown summary to this file"), Flag.optional),
    upload: Flag.Boolean("upload").pipe(Flag.withDescription("Send the report to Warmbuild"), Flag.withDefault(false)),
  },
  (o) =>
    Effect.gen(function* () {
      const ws = resolve(o.workspace);
      const report = collect({ since: o.since, workspace: ws, roots: defaultRoots(process.env, ws), statsFile: Option.getOrUndefined(o.stats) });
      const builds = report.builds.length;
      const tests = report.tests.length;
      yield* Console.log(`warmbuild: CI report from ${builds} build log${builds === 1 ? "" : "s"} and ${tests} result bundle${tests === 1 ? "" : "s"}`);
      for (const p of report.problems) yield* Console.log(`warmbuild: not read: ${p}`);
      if (Option.isSome(o.out)) writeFileSync(o.out.value, JSON.stringify(report));
      const summaryFile = Option.getOrUndefined(o.summary);
      if (summaryFile) appendFileSync(summaryFile, `${markdown(report)}\n`);
      if (o.upload && builds + tests > 0) {
        yield* Effect.gen(function* () {
          const transport = yield* Transport;
          yield* transport.ciReport(report);
        }).pipe(
          Effect.provide(httpTransport(o.url).pipe(Layer.provide(CredentialSource.fromEnv))),
          Effect.andThen(Console.log("warmbuild: CI report uploaded")),
          Effect.catch((e) => Console.log(`warmbuild: CI report not uploaded: ${e.message}`)),
        );
      }
    }),
).pipe(Command.withDescription("Collect where the job's time went from Xcode's logs and result bundles"));

const root = Command.make("warmbuild").pipe(
  Command.withDescription("Warmbuild: a remote compilation cache for Xcode"),
  Command.withSubcommands([loginCommand, runCommand, reportCommand, startCommand, stopCommand, flagsCommand, serveCommand, superviseCommand, selftestCommand]),
);

root.pipe(Command.run({ version: "0.1.0" }), Effect.provide(NodeServices.layer), NodeRuntime.runMain);
