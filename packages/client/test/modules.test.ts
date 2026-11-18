import { describe, expect, it } from "@effect/vitest";
import type { CiReport } from "@warmbuild/api/CiReport";
import { findings } from "@warmbuild/api/Findings";
import { adviseSplits, modulesView, partFolders } from "@warmbuild/api/Modules";
import { formatModules, swiftFilesPerCommit } from "../src/modules/Local.ts";
import { moduleStructure } from "../src/modules/Structure.ts";

// An app shaped like billet's: a Server layer that uses only the Model, screens that use everything.
const app = (): Record<string, string> => {
  const files: Record<string, string> = {
    "apps/ios/project.yml": "targets:\n  App:\n    type: application\n    sources: [App]\n  AppTests:\n    type: bundle.unit-test\n    sources: [AppTests]\n",
  };
  for (let i = 0; i < 6; i++) files[`apps/ios/App/Model/Model${i}.swift`] = `struct Model${i} { var id = ${i} }\n`;
  for (let i = 0; i < 8; i++) files[`apps/ios/App/Server/Sync${i}.swift`] = `final class Sync${i} {\n  var model = Model${i % 6}()\n  func pull() {}\n}\n`;
  for (let i = 0; i < 20; i++) files[`apps/ios/App/UI/Screen${i}.swift`] = `struct Screen${i} {\n  let sync = Sync${i % 8}()\n  let other = Screen${(i + 1) % 20}()\n${"  // layout\n".repeat(30)}}\n`;
  files["apps/ios/App/AppMain.swift"] = "struct AppMain { let s = Screen0() }\n";
  return files;
};

describe("module structure", () => {
  it("finds the parts of a big module that need nothing else from it", () => {
    const files = app();
    const [m] = moduleStructure(Object.keys(files), (p) => files[p] ?? null);
    expect(m).toMatchObject({ target: "App", root: "apps/ios/App", fileCount: 35 });
    const server = m!.candidates.find((c) => c.folder === "apps/ios/App/Server")!;
    expect(server.fileCount).toBe(14);
    expect(server.pulledIn).toBe(6);
    expect(server.usedBy).toEqual(["UI"]);
    // The screens reference one another and the server: moving them takes most of the module.
    expect(m!.candidates.find((c) => c.folder === "apps/ios/App/UI")).toBeUndefined();
    expect(partFolders(m!.root, server.files)).toEqual([{ folder: "Server", files: 8 }, { folder: "Model", files: 6 }]);
  });

  it("advises the part most changes leave alone, with the time it would save", () => {
    const files = app();
    const [m] = moduleStructure(Object.keys(files), (p) => files[p] ?? null);
    const changes = [["apps/ios/App/UI/Screen1.swift"], ["apps/ios/App/UI/Screen2.swift", "README.md"], ["apps/ios/App/Server/Sync1.swift"], ["packages/x/Sources/X/X.swift"]];
    const a = adviseSplits(m!, changes, 100_000);
    expect(a).toMatchObject({ target: "App", changes: 4, touched: 3 });
    expect(a.splits[0]).toMatchObject({ folder: "apps/ios/App/Server", spared: 2 });
    expect(a.splits[0]!.sparedShare).toBeCloseTo(2 / 3);
    expect(a.splits[0]!.saveMs).toBe(Math.round((100_000 * a.splits[0]!.lines) / m!.lines));
    const text = formatModules("o/app", null, [a], "commits").join("\n");
    expect(text).toContain("App: 35 files");
    expect(text).toContain("apps/ios/App/Server and what it uses: 14 files");
    expect(text).toContain("(Server (8), Model (6)); used by UI. Moving them to a package would save ~");
    expect(text).toContain("on 67% of the commits that touch App");
  });
});

const job = (pr: number | null, targets: Array<{ name: string; compileMs: number; cacheHits: number; cacheMisses: number; swiftWallMs?: number }>, extra: Partial<CiReport> = {}): CiReport => ({
  version: 1,
  job: { workflow: "iOS", job: "app", runId: "1", runAttempt: 1, sha: "s", ref: pr ? `refs/pull/${pr}/merge` : "refs/heads/main", event: pr ? "pull_request" : "push", pr, runner: "", xcode: "" },
  startedAt: 0,
  finishedAt: 300_000,
  cache: null,
  builds: [
    {
      title: "Build",
      startedAt: 0,
      wallMs: 200_000,
      status: "complete",
      categories: { compile: { tasks: 10, taskMs: 200_000, wallMs: 100_000, soleMs: 0, shareMs: 100_000 } },
      rules: [],
      targets: targets.map((t) => ({ ...t, tasks: 10, taskMs: t.compileMs })),
      slowTasks: [],
      cacheHits: 0,
      cacheMisses: 0,
    },
  ],
  tests: [],
  catalogs: [],
  cars: [],
  problems: [],
  ...extra,
});

describe("modules over CI jobs", () => {
  it("counts misses, pull requests and the targets that recompile with each", () => {
    // Seven batch jobs side by side: 120 s of task time, 50 s of the build's.
    const appMiss = { name: "App", compileMs: 120_000, cacheHits: 0, cacheMisses: 8, swiftWallMs: 50_000 };
    const appHit = { ...appMiss, compileMs: 9_000, cacheHits: 8, cacheMisses: 0, swiftWallMs: 3_000 };
    const testsMiss = { name: "AppTests", compileMs: 20_000, cacheHits: 2, cacheMisses: 4 };
    const files = app();
    const modules = moduleStructure(Object.keys(files), (p) => files[p] ?? null);
    const reports = [
      job(3, [appMiss, testsMiss], { changes: { swift: ["apps/ios/App/UI/Screen3.swift"] } }),
      job(2, [appMiss, testsMiss], { changes: { swift: ["apps/ios/App/UI/Screen1.swift"] } }),
      job(2, [appMiss, testsMiss], { changes: { swift: ["apps/ios/App/Server/Sync1.swift"] } }),
      job(null, [appHit], { modules }),
      job(1, [appMiss, { ...testsMiss, cacheMisses: 0 }], { changes: { swift: ["apps/ios/App/UI/Screen2.swift"] } }),
    ];
    const v = modulesView(reports)!;
    const appStat = v.modules.find((m) => m.target === "App")!;
    // The wall time its Swift tasks ran, not their task time added up.
    expect(appStat).toMatchObject({ jobs: 5, missJobs: 4, prs: 3, compileMs: 50_000, totalMs: 200_000, pulls: [{ target: "AppTests", share: 0.75 }] });
    // A report without it: task time scaled by the build's compile parallelism (0.5).
    expect(v.modules.find((m) => m.target === "AppTests")!.compileMs).toBe(10_000);
    // One entry per pull request (its newest job): #3, #2 (Screen1), #1.
    expect(v.advice[0]).toMatchObject({ target: "App", changes: 3, touched: 3, compileMs: 50_000 });
    expect(v.advice[0]!.splits[0]).toMatchObject({ folder: "apps/ios/App/Server", spared: 3 });
    const f = findings(reports).find((x) => x.kind === "module-split")!;
    expect(f.title).toBe("App recompiles in full on 3 pull requests out of 3");
    expect(f.detail).toContain("misses the cache for every compile job of it");
    expect(f.detail).toContain("about 50 s of build time per miss");
    expect(f.detail).toContain("it missed in 4 of 5 jobs, and AppTests recompiled with it");
    expect(f.saveMs).toBe(v.advice[0]!.splits[0]!.saveMs);
  });
});

describe("local commits", () => {
  it("lists each commit's Swift files, leaving out commits that changed none", () => {
    const log = "\x01\n\nApp/A.swift\nREADME.md\n\x01\n\ndocs/x.md\n\x01\n\n  App/B.swift  \nApp/C.swift\n";
    expect(swiftFilesPerCommit(log)).toEqual([["App/A.swift"], ["App/B.swift", "App/C.swift"]]);
    expect(swiftFilesPerCommit("")).toEqual([]);
  });
});
