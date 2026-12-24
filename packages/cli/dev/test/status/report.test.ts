import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import {
  formatStatus,
  STATUS_SCHEMA_VERSION,
  StatusReport,
  statusJson,
} from "../../src/status/report.ts";
import { richStyle } from "@warmbuild/core/terminal/output";

const ESCAPE = String.fromCharCode(0x1b);
const STYLE_SEQUENCE = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "g");
const withoutEscapes = (line: string) => line.replace(STYLE_SEQUENCE, "");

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
  prewarm: null,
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
});

const failedPrewarm: StatusReport["prewarm"] = {
  window: "05:00-09:00",
  inWindow: true,
  nextWindowAt: NOW + 86_400_000,
  heldBack: null,
  running: null,
  projects: [
    {
      checkout: "/Users/you/src/app",
      ref: "origin/main",
      command: ["nix", "run", ".#prewarm"],
      path: "/usr/bin",
      addedAt: 0,
      log: "/Users/you/.warmbuild/prewarm/logs/app-1.log",
      lastRun: {
        trigger: "schedule",
        startedAt: NOW - 3_600_000,
        endedAt: NOW - 3_000_000,
        ref: "origin/main",
        sha: "0123456789abcdef",
        outcome: "failed",
        exitCode: 65,
        message: null,
        log: "/Users/you/.warmbuild/prewarm/logs/app-1.log",
      },
      lastSuccess: null,
      checked: { at: NOW - 3_600_000, sha: "0123456789abcdef", upToDate: false },
    },
  ],
};

describe("status: prewarm", () => {
  const prewarmed: StatusReport = { ...report, prewarm: failedPrewarm };

  it("shows the window and each project's last result, with the log when it failed", () => {
    expect(formatStatus(prewarmed, "/Users/you").slice(-4)).toEqual([
      "  Prewarm      daily 05:00-09:00 when the Mac is idle; in the window now",
      "               ~/src/app (origin/main): failed 50 min ago after 10 min at 01234567 " +
        "(exit 65)",
      "               $ nix run .#prewarm",
      "               log ~/.warmbuild/prewarm/logs/app-1.log",
    ]);
  });

  it("round-trips through the JSON schema", () => {
    const parsed = JSON.parse(statusJson(prewarmed));
    expect(Schema.decodeUnknownSync(StatusReport)(parsed)).toEqual(prewarmed);
  });
});
