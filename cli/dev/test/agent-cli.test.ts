import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Console, Effect, Layer, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { programHash, devPaths, writeReady, writeXcconfig } from "../src/dev.ts";
import { devStatus, devStop, devWait } from "../src/dev-commands.ts";
import {
  EXIT_ERROR,
  EXIT_OK,
  EXIT_TIMEOUT,
  EXIT_USAGE,
  helpExitCode,
  isShowHelp,
} from "@warmbuild/core/exit-codes";
import { quietly } from "@warmbuild/core/quiet";
import {
  formatStatus,
  STATUS_SCHEMA_VERSION,
  StatusReport,
  statusJson,
} from "../src/status-report.ts";
import { richStyle } from "@warmbuild/core/terminal-output";

// The text a terminal shows, without its colour codes.
const withoutEscapes = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-agent-")));

// A Mac's ~/.warmbuild in a temporary folder, and no login.
const devHome = () => {
  const home = temp();
  const environment = {
    WARMBUILD_HOME: home,
    WARMBUILD_CREDENTIALS: join(home, "no-credentials.json"),
    HOME: home,
  };
  // status's diagnosis may ask GitHub and Warmbuild; the tests pass their own.
  const layer = Layer.mergeAll(
    NodeServices.layer,
    FetchHttpClient.layer,
    ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment)),
  );
  return { paths: devPaths(home), layer };
};

const capture = () => {
  const out: Array<string> = [];
  const err: Array<string> = [];
  const console: Console.Console = {
    ...globalThis.console,
    log: (...args: Array<unknown>) => void out.push(args.join(" ")),
    error: (...args: Array<unknown>) => void err.push(args.join(" ")),
  };
  return { out, err, console };
};

const NOW = Date.UTC(2026, 10, 17, 12);

const report: StatusReport = {
  schemaVersion: STATUS_SCHEMA_VERSION,
  generatedAt: NOW,
  running: true,
  server: "answers",
  pid: 4242,
  version: "1.13.0",
  mode: "read-only",
  xcconfig: "/Users/you/.warmbuild/warmbuild.xcconfig",
  account: "acme",
  tokenExpiresAt: NOW + 86_400_000,
  sourceRoot: "/Users/you/src/app",
  checkouts: ["/Users/you/src/app", "/Users/you/src/app-feature"],
  repositories: ["/Users/you/src/app"],
  projects: { App: "ios", Kit: "" },
  conflicts: [],
  unmappable: [],
  worktrees: [
    {
      path: "/Users/you/src/app",
      counted: true,
      lastBuild: {
        startedAt: NOW - 60_000,
        endedAt: NOW - 12_000,
        hits: 9,
        misses: 1,
        hitRate: 0.9,
      },
      disk: { bytes: 4.2e9, derivedData: ["/Users/you/Library/Developer/Xcode/DerivedData/A"] },
    },
    { path: "/Users/you/src/app-feature", counted: false, lastBuild: null, disk: null },
  ],
  lastBuild: {
    startedAt: NOW - 60_000,
    endedAt: NOW - 12_000,
    hits: 9,
    misses: 1,
    hitRate: 0.9,
    remoteHits: 7,
    localHits: 2,
    mbDown: 12.34,
    mbUp: 0,
    httpFailures: 3,
    failedRequests: { network: 2, token: 1, key: 0, account: 0, server: 0 },
    estimatedSavedMs: 1800,
  },
  localTier: {
    path: "/Users/you/.warmbuild/store",
    bytes: 6.25e9,
    measuredAt: NOW - 180_000,
    lastGcAt: null,
    maxBytes: null,
    freeBytes: null,
    lowDisk: false,
  },
  diagnosis: null,
};

describe("status --json", () => {
  it("is versioned and decodes with its schema", () => {
    const parsed = JSON.parse(statusJson(report));
    expect(parsed.schemaVersion).toBe(1);
    expect(Schema.decodeUnknownSync(StatusReport)(parsed)).toEqual(report);
  });

  it("prints the text from the same report: a header, then fields in a column", () => {
    expect(formatStatus(report, "/Users/you")).toEqual([
      "● Warmbuild 1.13.0: on (read-only), pid 4242",
      "",
      `  Account      acme (token until ${new Date(NOW + 86_400_000).toLocaleDateString()})`,
      "  Source root  /tmp/warmbuild/src → /Users/you/src/app",
      "               for #filePath and the debugger; keys do not depend on it",
      "  Projects     App (ios)",
      "               Kit (.)",
      "  Last build   12 s ago, all worktrees",
      "               hits 9 (7 from Warmbuild, 2 local), misses 1, hit rate 90%",
      "               down 12.3 MB, up 0.0 MB, failed requests 3 (network 2, token 1)",
      "  Saved        9 of 10 compile tasks from the cache, about \u22122 s (estimate)",
      "               why a target missed: warmbuild why-miss <target> compares it with the CI " +
        "jobs that built it",
      "  Worktrees    2, 1 built since the cache started",
      "               ~/src/app: 12 s ago, hits 9, misses 1, hit rate 90%",
      "               1 worktree without a socket of their own: their builds count only in the " +
        "total",
      "  Local tier   6.3 GB in ~/.warmbuild/store (measured 3 min ago); last GC: none yet",
      "  DerivedData  4.2 GB in 1 worktree",
      "               ~/src/app: 4.2 GB",
    ]);
  });

  it("says when the cache is off, and why, with the fix as a command", () => {
    const off: StatusReport = {
      ...report,
      running: false,
      server: "off",
      pid: null,
      diagnosis: {
        id: "server",
        detail: "The cache server is not running: builds run without the cache.",
        fix: "warmbuild start   (in your repository)",
      },
    };
    const lines = formatStatus(off, "/Users/you");
    expect(lines[0]).toBe("○ Warmbuild: off, builds run without the cache (warmbuild start)");
    expect(lines.slice(-5)).toEqual([
      "",
      "  ! Why: The cache server is not running: builds run without the cache.",
      "      warmbuild start",
      "      (in your repository)",
      "    (warmbuild doctor runs every check)",
    ]);
  });

  it("names a slow server as running, and a starting one with its pid", () => {
    const slow = formatStatus({ ...report, server: "slow" }, "/Users/you");
    expect(slow[0]).toBe(
      "● Warmbuild 1.13.0: on (read-only), pid 4242, slow to answer (this Mac is busy)",
    );
    const starting: StatusReport = { ...report, running: false, server: "starting" };
    expect(formatStatus(starting, "/Users/you")[0]).toBe(
      "○ Warmbuild: off, starting (pid 4242); builds run without the cache until it serves",
    );
  });

  it("points at doctor when no build has reached the cache yet", () => {
    const lines = formatStatus({ ...report, lastBuild: null }, "/Users/you");
    const at = lines.indexOf("  Last build   none seen yet");
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 1]).toContain("warmbuild doctor checks that Xcode and xcodebuild reach");
  });

  it("shows the local tier's cap, the free disk space and a warning when the disk is low", () => {
    const GIB = 1024 ** 3;
    const swept: StatusReport = {
      ...report,
      localTier: {
        ...report.localTier,
        lastGcAt: NOW - 120_000,
        maxBytes: 10 * GIB,
        freeBytes: 4 * GIB,
        lowDisk: true,
      },
    };
    const lines = formatStatus(swept, "/Users/you");
    expect(lines).toContain(
      "  Local tier   6.3 GB in ~/.warmbuild/store (measured 3 min ago); last GC 2 min ago",
    );
    expect(lines).toContain(
      "               cap 10 GiB, disk 4 GiB free (warmbuild gc shrinks it now)",
    );
    expect(lines.join("\n")).toContain("\n  ! warning: only 4 GiB free on the disk");
    expect(formatStatus(report, "/Users/you").join("\n")).not.toContain("warmbuild gc shrinks");
  });

  it("says when the disk has not been measured yet", () => {
    const unmeasured: StatusReport = {
      ...report,
      worktrees: report.worktrees.map((worktree) => ({ ...worktree, disk: null })),
      localTier: { ...report.localTier, bytes: null, measuredAt: null },
    };
    const lines = formatStatus(unmeasured, "/Users/you");
    expect(lines.join("\n")).toContain("Local tier   ~/.warmbuild/store, not measured yet");
    expect(lines.join("\n")).not.toContain("DerivedData");
  });

  it("styles the same text in a terminal, and only styles it", () => {
    const rich = formatStatus(report, "/Users/you", richStyle("256"));
    expect(rich.map(withoutEscapes)).toEqual(formatStatus(report, "/Users/you"));
    expect(rich[0]).toContain("\x1b[38;5;166m");
  });

  it.live("reports a cache that is off with exit 1, in the schema", () =>
    Effect.gen(function* () {
      const { out, console } = capture();
      const code = yield* devStatus({ json: true, diagnose: () => Effect.succeed([]) }).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect(code).toBe(EXIT_ERROR);
      const status = Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
      expect(status).toMatchObject({ running: false, pid: null, account: null, lastBuild: null });
    }).pipe(Effect.provide(devHome().layer)),
  );
});

describe("status on a busy Mac", () => {
  // A live daemon that pointed builds at its socket, whose server does not answer in time.
  const busyHome = () => {
    const dev = devHome();
    writeFileSync(dev.paths.pid, String(process.pid));
    writeFileSync(dev.paths.socket, "");
    return dev;
  };
  const noAnswer = () => Effect.succeed(false);

  it.live("reports a server that is slow to answer as running, with exit 0", () => {
    const dev = busyHome();
    return Effect.gen(function* () {
      yield* writeXcconfig(dev.paths, true);
      const { out, console } = capture();
      const options = { json: true, answers: noAnswer, diagnose: () => Effect.succeed([]) };
      const code = yield* devStatus(options).pipe(Effect.provideService(Console.Console, console));
      expect(code).toBe(EXIT_OK);
      const status = Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
      expect(status).toMatchObject({ running: true, server: "slow", pid: process.pid });
    }).pipe(Effect.provide(dev.layer));
  });

  it.live("takes the pid from launchd while the daemon boots", () => {
    const dev = devHome();
    return Effect.gen(function* () {
      const { out, console } = capture();
      const options = {
        json: true,
        answers: noAnswer,
        launchdPid: () => Effect.succeed<number | undefined>(process.pid),
        diagnose: () => Effect.succeed([]),
      };
      const code = yield* devStatus(options).pipe(Effect.provideService(Console.Console, console));
      expect(code).toBe(EXIT_ERROR);
      const status = Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
      expect(status).toMatchObject({ running: false, server: "starting", pid: process.pid });
    }).pipe(Effect.provide(dev.layer));
  });
});

describe("status reads the daemon's scan", () => {
  const savedScan = {
    repositories: ["/Users/you/src/app"],
    worktrees: ["/Users/you/src/app", "/Users/you/src/app-feature"],
    projects: { App: "ios" },
    conflicts: [],
    unmappable: [],
  };

  const statusJsonWith = (answers: () => Effect.Effect<boolean>) =>
    Effect.gen(function* () {
      const { out, console } = capture();
      const options = { json: true, answers, diagnose: () => Effect.succeed([]) };
      yield* devStatus(options).pipe(Effect.provideService(Console.Console, console));
      return Schema.decodeUnknownSync(StatusReport)(JSON.parse(out.join("\n")));
    });

  it.live("while the daemon runs, instead of starting git for every worktree", () => {
    const dev = devHome();
    writeFileSync(dev.paths.pid, String(process.pid));
    writeFileSync(dev.paths.linked, JSON.stringify(savedScan));
    return Effect.gen(function* () {
      yield* writeXcconfig(dev.paths, true);
      const status = yield* statusJsonWith(() => Effect.succeed(true));
      expect(status.repositories).toEqual(savedScan.repositories);
      expect(status.worktrees.map((worktree) => worktree.path)).toEqual(savedScan.worktrees);
      expect(status.projects).toEqual({ App: "ios" });
    }).pipe(Effect.provide(dev.layer));
  });

  it.live("not when the daemon is off: its last scan may be stale", () => {
    const dev = devHome();
    writeFileSync(dev.paths.linked, JSON.stringify(savedScan));
    return Effect.gen(function* () {
      const status = yield* statusJsonWith(() => Effect.succeed(false));
      expect(status.running).toBe(false);
      expect(status.worktrees).toEqual([]);
    }).pipe(Effect.provide(dev.layer));
  });
});

describe("wait", () => {
  it.live("exits 1 at once when the cache is off", () =>
    Effect.gen(function* () {
      const { err, console } = capture();
      const code = yield* devWait(60_000).pipe(Effect.provideService(Console.Console, console));
      expect(code).toBe(EXIT_ERROR);
      expect(err.join("\n")).toContain("the cache is off");
    }).pipe(Effect.provide(devHome().layer)),
  );

  it.live("exits 0 once the daemon is ready", () => {
    const { paths, layer } = devHome();
    return Effect.gen(function* () {
      writeFileSync(paths.pid, String(process.pid));
      yield* writeXcconfig(paths, true);
      yield* writeReady(paths, { pid: process.pid, bundle: yield* programHash(paths) });
      const { out, console } = capture();
      const code = yield* devWait(5_000, { pollMs: 20, answers: () => Effect.succeed(true) }).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect(code).toBe(EXIT_OK);
      expect(out).toEqual(["Warmbuild: on (read-only)"]);
    }).pipe(Effect.provide(layer));
  });

  it.live("exits 124 when the daemon runs but is not ready in time", () => {
    const { paths, layer } = devHome();
    return Effect.gen(function* () {
      writeFileSync(paths.pid, String(process.pid));
      const { err, console } = capture();
      const code = yield* devWait(200, { pollMs: 20, answers: () => Effect.succeed(true) }).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect(code).toBe(EXIT_TIMEOUT);
      expect(err.join("\n")).toContain("not ready after 0 s");
    }).pipe(Effect.provide(layer));
  });
});

describe("--quiet", () => {
  it.live("drops what a step prints", () =>
    Effect.gen(function* () {
      const { out, err, console } = capture();
      yield* quietly(Effect.all([Console.log("detail"), Console.error("more")])).pipe(
        Effect.provideService(Console.Console, console),
      );
      expect([...out, ...err]).toEqual([]);
    }),
  );

  it.live("stop prints one line", () =>
    Effect.gen(function* () {
      const { out, console } = capture();
      yield* devStop({ quiet: true }).pipe(Effect.provideService(Console.Console, console));
      expect(out).toEqual(["Warmbuild: off"]);
    }).pipe(Effect.provide(devHome().layer)),
  );
});

describe("exit codes", () => {
  const command = Command.make("probe", { verbose: Flag.Boolean("verbose") }, () => Effect.void);
  const exitCodeFor = (args: ReadonlyArray<string>) =>
    Command.runWith(command, { version: "0", renderErrors: false })(args).pipe(
      Effect.as(EXIT_OK),
      Effect.catchIf(isShowHelp, (help) => Effect.succeed(helpExitCode(help))),
      quietly,
    );

  it.live("are 2 for a wrong command line and 0 for --help", () =>
    Effect.gen(function* () {
      expect(yield* exitCodeFor(["--bogus"])).toBe(EXIT_USAGE);
      expect(yield* exitCodeFor(["--help"])).toBe(EXIT_OK);
      expect(yield* exitCodeFor(["--verbose"])).toBe(EXIT_OK);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
