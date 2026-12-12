import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { devPaths, readLastBuild, summarize, writeSeenBuilds } from "../src/dev.ts";
import {
  foldersByWorktree,
  measureDiskUsage,
  parseDu,
  readDiskUsage,
  workspacePathOf,
} from "../src/disk-usage.ts";
import { failureStat, statNames } from "@warmbuild/cas/stats";
import { toTransportError } from "@warmbuild/cas/transport";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-details-")));

const write = (path: string, contents: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, contents);
};

const infoPlist = (workspace: string) =>
  '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n' +
  "\t<key>LastAccessedDate</key>\n\t<date>2026-11-16T10:00:00Z</date>\n" +
  `\t<key>WorkspacePath</key>\n\t<string>${workspace}</string>\n</dict>\n</plist>\n`;

describe("disk usage", () => {
  it("reads du's sizes and DerivedData's project", () => {
    expect(parseDu("12\t/a\n3\t/b c\ngarbage\n")).toEqual({ "/a": 12 * 1024, "/b c": 3 * 1024 });
    expect(workspacePathOf(infoPlist("/Users/you/src/a&amp;b/App.xcodeproj"))).toBe(
      "/Users/you/src/a&b/App.xcodeproj",
    );
    expect(workspacePathOf("<plist></plist>")).toBeUndefined();
  });

  it("gives each worktree its folders once, and none to a worktree without builds", () => {
    const byWorktree = foldersByWorktree(
      ["/w/app", "/w/app-feature"],
      [
        { folder: "/dd/App-a", worktree: "/w/app" },
        { folder: "/dd/App-a", worktree: "/w/app" },
        { folder: "/custom/dd", worktree: "/w/app" },
      ],
    );
    expect(byWorktree).toEqual({ "/w/app": ["/dd/App-a", "/custom/dd"], "/w/app-feature": [] });
  });

  it.live("measures the local tier and each worktree's DerivedData", () => {
    const home = temp();
    const paths = devPaths(join(home, ".warmbuild"));
    const app = join(home, "src", "app");
    const feature = join(home, "src", "app-feature");
    const derivedData = join(home, "Library/Developer/Xcode/DerivedData");
    write(join(paths.store, "obj", "a"), "x".repeat(64 * 1024));
    // Xcode's default DerivedData for the app worktree, and one for a project elsewhere.
    write(join(derivedData, "App-a", "info.plist"), infoPlist(join(app, "ios/App.xcodeproj")));
    write(join(derivedData, "App-a", "Build", "big"), "y".repeat(256 * 1024));
    write(join(derivedData, "Other-b", "info.plist"), infoPlist("/elsewhere/Other.xcodeproj"));
    // A -derivedDataPath the daemon saw a build of the feature worktree use.
    const custom = join(home, "dd-feature");
    write(join(custom, "Build", "big"), "z".repeat(128 * 1024));
    const environment = { HOME: home, WARMBUILD_HOME: paths.home };
    const layer = Layer.mergeAll(
      NodeServices.layer,
      ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment)),
    );
    return Effect.gen(function* () {
      const seen = { pid: 1, worktree: feature, derivedData: custom, startedAt: 0 };
      yield* writeSeenBuilds(paths, [seen]);
      yield* measureDiskUsage(paths, [app, feature], 1000);
      const usage = yield* readDiskUsage(paths);
      expect(usage?.measuredAt).toBe(1000);
      expect(usage?.localTierBytes).toBeGreaterThanOrEqual(64 * 1024);
      const [appDisk, featureDisk] = usage!.worktrees;
      expect(appDisk).toMatchObject({ path: app, derivedData: [join(derivedData, "App-a")] });
      expect(appDisk!.bytes).toBeGreaterThanOrEqual(256 * 1024);
      expect(featureDisk).toMatchObject({ path: feature, derivedData: [custom] });
      expect(featureDisk!.bytes).toBeGreaterThanOrEqual(128 * 1024);
    }).pipe(Effect.provide(layer));
  });
});

describe("failed requests", () => {
  it("are classified by reason", () => {
    const reasonOf = (error: unknown) => toTransportError(error).reason;
    expect(reasonOf({ _tag: "Unauthorized", message: "expired" })).toBe("token");
    expect(reasonOf({ _tag: "NotApproved", tenant: "acme", status: "pending" })).toBe("account");
    expect(reasonOf({ _tag: "QuotaExceeded", quota: "storage" })).toBe("account");
    expect(reasonOf({ _tag: "BadBatch", message: "key too long" })).toBe("key");
    const offline = { _tag: "HttpClientError", reason: { _tag: "TransportError" }, message: "" };
    expect(reasonOf(offline)).toBe("network");
    const badStatus = { _tag: "HttpClientError", reason: { _tag: "StatusCodeError" } };
    expect(reasonOf(badStatus)).toBe("server");
    expect(reasonOf(new Error("odd answer"))).toBe("server");
    expect(failureStat("token")).toBe("failedToken");
  });

  it.live("still reads a last build an older version wrote, without the reasons", () => {
    const paths = devPaths(temp());
    const older = statNames.filter((name) => !name.startsWith("failed"));
    const counters = Object.fromEntries(older.map((name) => [name, 0]));
    writeFileSync(
      paths.lastBuild,
      JSON.stringify({ startedAt: 1, endedAt: 2, counters: { ...counters, httpFailures: 4 } }),
    );
    return Effect.gen(function* () {
      const last = yield* readLastBuild(paths);
      expect(last).toBeDefined();
      const summary = summarize(last!.counters);
      expect(summary.httpFailures).toBe(4);
      expect(summary.failedRequests).toEqual({
        network: 0,
        token: 0,
        key: 0,
        account: 0,
        server: 0,
      });
    }).pipe(Effect.provide(NodeServices.layer));
  });
});
