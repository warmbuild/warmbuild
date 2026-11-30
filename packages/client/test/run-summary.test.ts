import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { buildLogCounts, derivedDataRoot, runLookups, runSummaryLine } from "../src/run-summary.ts";
import { slf } from "./slf.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-run-summary-")));

describe("runLookups", () => {
  it("takes the server's counts when it was asked", () => {
    const lookups = runLookups({ hits: 3, misses: 1 }, { hits: 9, misses: 0 });
    expect(lookups).toEqual({ source: "server", hits: 3, misses: 1 });
    expect(runSummaryLine(lookups, null)).toBe("3 of 4 compile tasks from the cache");
  });

  it("counts the build log's hits when only this Mac's cache answered", () => {
    const lookups = runLookups({ hits: 0, misses: 0 }, { hits: 128, misses: 0 });
    expect(lookups).toEqual({ source: "local", hits: 128, misses: 0 });
    expect(runSummaryLine(lookups, 90_000)).toBe(
      "128 of 128 compile tasks from the cache, about −2 min (estimate) " +
        "(this Mac's cache, no request to Warmbuild)",
    );
  });

  it("says an up-to-date build compiled nothing", () => {
    const lookups = runLookups({ hits: 0, misses: 0 }, { hits: 0, misses: 0 });
    expect(runSummaryLine(lookups, null)).toBe("nothing to compile, the build was up to date");
  });

  it("still prints a line when there is no build log to count", () => {
    const lookups = runLookups({ hits: 0, misses: 0 }, undefined);
    expect(runSummaryLine(lookups, null)).toContain("the cache server was asked nothing");
  });
});

describe("buildLogCounts", () => {
  it("finds -derivedDataPath relative to the build's directory, else Xcode's default", () => {
    expect(derivedDataRoot(["build", "-derivedDataPath", "dd"], "/w", "/Users/a")).toBe("/w/dd");
    expect(derivedDataRoot(["build"], "/w", "/Users/a")).toBe(
      "/Users/a/Library/Developer/Xcode/DerivedData",
    );
  });

  it.live("counts the cache hits and misses of the logs written since the build started", () =>
    Effect.gen(function* () {
      const cwd = temp();
      const logs = join(cwd, "dd", "Logs", "Build");
      mkdirSync(logs, { recursive: true });
      const since = Date.now() - 1_000;
      const log = slf([
        { signature: "SwiftCompile normal arm64 A.swift", text: "Cache hit\n" },
        { signature: "SwiftCompile normal arm64 B.swift", text: "Cache hit\n" },
        { signature: "CompileC normal arm64 c.m", text: "Cache miss\n" },
      ]);
      writeFileSync(join(logs, "new.xcactivitylog"), log);
      const old = join(logs, "old.xcactivitylog");
      writeFileSync(old, log);
      const before = new Date(since - 60_000);
      utimesSync(old, before, before);
      const counts = yield* buildLogCounts(["build", "-derivedDataPath", "dd"], cwd, since);
      expect(counts).toEqual({ hits: 2, misses: 1 });
      const none = yield* buildLogCounts(["build", "-derivedDataPath", "none"], cwd, since);
      expect(none).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
