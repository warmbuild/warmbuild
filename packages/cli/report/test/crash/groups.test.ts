import { crashGroups, crashSignature, earlierOccurrence } from "@warmbuild/api/ci-report/crashes";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { join } from "node:path";
import { collectCrashes } from "@warmbuild/crash/collect";
import { crashMarkdown } from "@warmbuild/crash/markdown";
import { crashLog, crashSummary, dashboardOf } from "@warmbuild/crash/summary";
import { setup, testNodes } from "./fixtures.ts";
import { inReport } from "../report-harness.ts";

const groupSetup = setup();
const groupCrashes = await Effect.runPromise(
  inReport(
    collectCrashes({
      since: 0,
      bundles: [{ path: "/b.xcresult", tests: { testNodes } }],
      products: [groupSetup.products],
      tmp: join(groupSetup.dir, "tmp"),
      diagnosticReports: [groupSetup.empty],
    }),
    { xcrun: groupSetup.xcrun },
  ),
);

const jobOf = (runId: string, ref: string, pr: number | null) => ({
  runId,
  runAttempt: 1,
  ref,
  pr,
  sha: "abc",
});
const insightsRow = (id: number, runId: string) => ({ id, runId, runAttempt: 1, job: "app" });

describe("crash groups", () => {
  const crashes = groupCrashes.crashes;

  it("gives the same crash in another build the same signature: offsets, lines and closure numbers do not count", () => {
    const app = crashes[0]!;
    const moved = app.frames.map((f) => ({
      ...f,
      symbol: f.symbol.replace(/closure #\d+/, "closure #7"),
      line: f.line === null ? null : f.line + 3,
    }));
    expect(crashSignature(app.exception, moved)).toBe(app.signature);
    expect(crashSignature("EXC_BAD_ACCESS (SIGSEGV)", app.frames)).not.toBe(app.signature);
  });

  it("groups crashes across jobs, newest first, and finds the run on main before this one", () => {
    const rows = [
      { id: 30, createdAt: 3, report: { job: jobOf("300", "refs/pull/7/merge", 7), crashes } },
      {
        id: 20,
        createdAt: 2,
        report: { job: jobOf("200", "refs/heads/main", null), crashes: [crashes[0]!] },
      },
      {
        id: 10,
        createdAt: 1,
        report: { job: jobOf("100", "refs/heads/main", null), crashes: [crashes[0]!] },
      },
    ];
    const groups = crashGroups(rows);
    expect(groups.map((g) => [g.process, g.jobs, g.onPullRequests])).toEqual([
      ["Billet", 3, 1],
      ["OurioUITests-Runner", 1, 1],
    ]);
    expect(earlierOccurrence(groups[0]!, 30)?.runId).toBe("200");
    expect(earlierOccurrence(groups[1]!, 30)).toBeUndefined();
  });

  it("writes the job summary under the failing test, with the earlier run and a link to the full report", () => {
    const md = crashMarkdown(crashes, {
      repository: "o/billet",
      link: (i) => `https://warmbuild.example/app/#/crash/${i}`,
      earlier: (c) =>
        c.process === "Billet"
          ? {
              runId: "200",
              runAttempt: 1,
              ref: "refs/heads/main",
              pr: null,
              sha: "abc",
              at: 0,
              reportId: 20,
              index: 0,
              test: null,
            }
          : undefined,
    });
    expect(md).toContain("#### Crashes");
    expect(md).toContain(
      "`OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack`",
    );
    expect(md).toContain("**Billet** (com.ourio.app) crashed: EXC_CRASH (SIGABRT)");
    expect(md).toContain(
      "MTLSimDriver`-[MTLSimDevice newBufferWithLength:options:pointer:copyBytes:deallocator:]",
    );
    expect(md).toContain(
      "Same crash as [run 200](https://github.com/o/billet/actions/runs/200) on main.",
    );
    expect(md).toContain("[Full symbolicated report](https://warmbuild.example/app/#/crash/0)");
    expect(md).not.toMatch(/\/Users\//);
  });

  it("after the upload, finds this job's report and the earlier run, and links the dashboard of the same stage", () => {
    const job = {
      workflow: "iOS",
      job: "app",
      runId: "300",
      runAttempt: 1,
      sha: "abc",
      ref: "refs/heads/main",
      event: "push",
      pr: null,
      runner: "",
      xcode: "",
    };
    const report = {
      version: 1,
      job,
      startedAt: 0,
      finishedAt: 1,
      cache: null,
      builds: [],
      tests: [],
      catalogs: [],
      cars: [],
      problems: [],
      crashes,
    } as const;
    const groups = crashGroups([
      { id: 31, createdAt: 3, report: { job: { ...job, runId: "300" }, crashes } },
      { id: 20, createdAt: 2, report: { job: { ...job, runId: "200" }, crashes: [crashes[0]!] } },
    ]);
    const insights = {
      repository: "o/billet",
      jobs: [insightsRow(31, "300"), insightsRow(20, "200")],
      split: {},
      findings: [],
      latest: null,
      selection: null,
      crashes: groups,
    } as never;
    const md = crashSummary(report as never, "o/billet", {
      insights,
      tenantId: "t1",
      cacheUrl: "https://cache-dev.example.com",
    });
    expect(md).toContain(
      "Same crash as [run 200](https://github.com/o/billet/actions/runs/200) on main.",
    );
    expect(md).toContain(
      "[Full symbolicated report](https://dev.example.com/app/#/t/t1/ci/o/billet/crash/31/0)",
    );
    const offline = crashSummary(report as never, "o/billet", undefined);
    expect(offline).toContain("crashed: EXC_CRASH (SIGABRT)");
    expect(offline).not.toMatch(/Same crash|Full symbolicated/);
    expect(dashboardOf("https://cache.example.com")).toBe("https://example.com");
    expect(dashboardOf("http://localhost:8787")).toBeUndefined();
    expect(crashLog(report as never, true)[0]).toBe(
      "::group::Warmbuild: Billet crashed (EXC_CRASH (SIGABRT)) in OurioUITests/RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack",
    );
  });
});
