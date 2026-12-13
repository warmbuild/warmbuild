import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cli, readerToken, startCacheWorker } from "./cache-worker.ts";

let mf: Miniflare;
let url: string;

beforeAll(async () => {
  ({ mf, url } = await startCacheWorker());
});

afterAll(async () => {
  await mf?.dispose();
});

describe("analytics commands against the cache API Worker", () => {
  const report = (sha: string, xcode: string, hits: number, misses: number) => ({
    version: 1,
    job: {
      workflow: "iOS",
      job: "app",
      runId: sha,
      runAttempt: 1,
      sha,
      ref: "refs/heads/main",
      event: "push",
      pr: null,
      runner: "macOS ARM64",
      xcode,
    },
    startedAt: 1_800_000_000_000,
    finishedAt: 1_800_000_300_000,
    cache: { hits, misses, bytesDown: 0, bytesUp: 0 },
    builds: [
      {
        title: "Build",
        startedAt: 1_800_000_000_000,
        wallMs: 200_000,
        status: "succeeded",
        categories: { compile: { tasks: 1, taskMs: 1000, wallMs: 1000, soleMs: 0, shareMs: 0 } },
        rules: [],
        targets: [
          {
            name: "App",
            tasks: 4,
            taskMs: 2000,
            compileMs: 1500,
            cacheHits: hits,
            cacheMisses: misses,
          },
        ],
        slowTasks: [],
        cacheHits: hits,
        cacheMisses: misses,
      },
    ],
    tests: [],
    catalogs: [],
    cars: [],
    problems: [],
  });

  const cliJson = async (...args: Array<string>) => {
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: mkdtempSync(join(tmpdir(), "wb-analytics-")),
      WARMBUILD_TOKEN: readerToken,
    };
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [cli, ...args, "--repo", "acme/app", "--url", url, "--json"],
      { env },
    );
    return JSON.parse(stdout);
  };

  it("reads builds, one report and a target's history with a read-only token", async () => {
    const db = await mf.getD1Database("DB");
    let at = Date.now() - 10_000;
    for (const [sha, xcode, hits, misses] of [
      ["aaa", "27.2", 50, 0],
      ["bbb", "27.3", 5, 45],
    ] as const) {
      const r = report(sha, xcode, hits, misses);
      at += 1000;
      await db
        .prepare(
          "INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, started_at, wall_ms, data, created_at) VALUES ('77', 'acme/app', ?, ?, 'app', ?, 'push', NULL, ?, 300000, ?, ?)",
        )
        .bind(r.job.ref, `acme/app/${sha}/1`, sha, r.startedAt, JSON.stringify(r), at)
        .run();
    }
    const jobs = await cliJson("builds");
    expect(jobs.map((j: { sha: string }) => j.sha)).toEqual(["bbb", "aaa"]);
    const latest = await cliJson("report");
    expect(latest.report.job.sha).toBe("bbb");
    expect(latest.view.targets[0]).toMatchObject({ name: "App", cacheHits: 5, cacheMisses: 45 });
    const why = await cliJson("why-miss", "App");
    expect(why.changed.map((c: { field: string }) => c.field)).toEqual(["xcode", "sha"]);
    const picked = await cliJson("why-miss");
    expect(picked.target).toBe("App");
    expect(picked.candidates.map((c: { name: string }) => c.name)).toEqual(["App"]);
    const findings = await cliJson("findings");
    expect(findings.repository).toBe("acme/app");
    const insights = await cliJson("insights");
    expect(insights.repository).toBe("acme/app");
    expect(await cliJson("tests", "--flaky")).toEqual([]);
  });
});
