// The landing page's agents terminal quotes `warmbuild status`. Its lines must be what the CLI
// prints for the same report, so a change to the status layout shows up here, not on the site.
import { describe, expect, it } from "vitest";
import { STATUS_SAMPLE_LINES } from "../../../apps/web/ui/content/agent-terminal.ts";
import { dateOf, formatStatus, type StatusReport } from "../src/status-report.ts";
import { VERSION } from "@warmbuild/core/version";

const NOW = Date.UTC(2026, 10, 30, 10, 0, 0);
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const HOME = "/Users/ana";
const TOKEN_EXPIRES_AT = NOW + 80 * DAY_MS;

const worktree = (name: string, minutesAgo: number, hits: number, misses: number) => ({
  path: `${HOME}/src/${name}`,
  counted: true,
  disk: null,
  lastBuild: {
    startedAt: NOW - (minutesAgo + 1) * MINUTE_MS,
    endedAt: NOW - minutesAgo * MINUTE_MS,
    hits,
    misses,
    hitRate: hits / (hits + misses),
  },
});

const WORKTREES = [
  worktree("shop", 2, 1840, 31),
  worktree("checkout-fix", 6, 1812, 59),
  worktree("search-v2", 9, 1853, 18),
  worktree("onboarding", 14, 1760, 111),
  worktree("dark-mode", 21, 1834, 37),
];

const REPORT: StatusReport = {
  schemaVersion: 1,
  generatedAt: NOW,
  running: true,
  server: "answers",
  pid: 4182,
  version: VERSION,
  mode: "read-only",
  xcconfig: `${HOME}/.warmbuild/warmbuild.xcconfig`,
  account: "ana",
  tokenExpiresAt: TOKEN_EXPIRES_AT,
  sourceRoot: `${HOME}/src/shop`,
  checkouts: WORKTREES.map((entry) => entry.path),
  repositories: ["acme/shop"],
  projects: { Shop: "" },
  conflicts: [],
  unmappable: [],
  worktrees: WORKTREES,
  lastBuild: {
    startedAt: NOW - 3 * MINUTE_MS,
    endedAt: NOW - 2 * MINUTE_MS,
    hits: 1840,
    misses: 31,
    hitRate: 1840 / 1871,
    remoteHits: 1795,
    localHits: 45,
    mbDown: 412.3,
    mbUp: 0,
    httpFailures: 0,
    failedRequests: { network: 0, token: 0, key: 0, account: 0, server: 0 },
    estimatedSavedMs: 4 * MINUTE_MS,
  },
  localTier: {
    path: `${HOME}/.warmbuild/store`,
    bytes: 6.2e9,
    measuredAt: NOW - 4 * MINUTE_MS,
    lastGcAt: NOW - 180 * MINUTE_MS,
    maxBytes: 10 * 2 ** 30,
    freeBytes: 182e9,
    lowDisk: false,
  },
  diagnosis: null,
};

// The sample writes the date as en-US does; the test machine's locale may write it otherwise.
const withLocalDate = (line: string) => line.replace("2/18/2027", dateOf(TOKEN_EXPIRES_AT));

// Each wanted line appears in the output, in order; lines left out of the sample are skipped.
const isInOrder = (output: ReadonlyArray<string>, wanted: ReadonlyArray<string>) => {
  let from = 0;
  for (const line of wanted) {
    const at = output.indexOf(line, from);
    if (at === -1) return false;
    from = at + 1;
  }
  return true;
};

describe("the landing page's warmbuild status", () => {
  it("is the CLI's own output for the sample report, in order", () => {
    const output = formatStatus(REPORT, HOME);
    const wanted = STATUS_SAMPLE_LINES.map(withLocalDate);
    expect(isInOrder(output, wanted), output.join("\n")).toBe(true);
  });

  it("shows the current release", () => {
    expect(STATUS_SAMPLE_LINES[0]).toContain(`Warmbuild ${VERSION}:`);
  });
});
