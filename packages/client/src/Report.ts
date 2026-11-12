import { type BuildLog, type CiReport, MAX_REPORT_BYTES, MAX_SELECTION_IDS, type TestCacheTarget, type TestRun } from "@warmbuild/api/CiReport";
import type { Crash } from "@warmbuild/api/Crashes";
import { findings, seconds, timeSplit, type Finding } from "@warmbuild/api/Findings";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseActivityLog } from "./ActivityLog.ts";
import { activityLogFromXcresult, summarizeBuild, type XcresultBuildLog } from "./BuildSummary.ts";
import { findCars, findDirs, scanCatalogs } from "./Catalogs.ts";
import { type BundleTests, collectCrashes } from "./crash/Collect.ts";
import { summarizeTests, type XcresultJson } from "./TestSummary.ts";
import { PLAN_VERSION, type Plan } from "./testcache/Plan.ts";
import { finishTypecheck } from "./typecheck/Collect.ts";
import { moduleStructure } from "./modules/Structure.ts";
import { typecheckMarkdown } from "./typecheck/Summary.ts";
import type { TypecheckBaseline } from "@warmbuild/api/Typecheck";
import { changeText, environmentChanges, environmentOf, hitRateOf, type EnvironmentView } from "@warmbuild/api/Environment";
import { jobCacheability } from "@warmbuild/api/Cacheability";

// Collects the CI report for the builds and tests that ran since `since`, from the files Xcode
// wrote: DerivedData logs and result bundles below `roots`, asset catalogs in `workspace`.

export interface CollectOptions {
  readonly since: number;
  readonly workspace: string;
  readonly roots: ReadonlyArray<string>;
  readonly statsFile?: string | undefined;
  readonly env?: NodeJS.ProcessEnv;
  // Runs xcrun with a timeout; replaced in tests.
  readonly xcrun?: (args: ReadonlyArray<string>, timeoutMs: number) => string | undefined;
  // Time all xcrun calls may take together; what does not fit is skipped and named in `problems`.
  readonly budgetMs?: number | undefined;
  readonly now?: number;
  // Where macOS writes crash reports (default ~/Library/Logs/DiagnosticReports); replaced in tests.
  readonly diagnosticReports?: ReadonlyArray<string>;
}

const MAX_LOGS = 12;
const MAX_BUNDLES = 10;
const SKIP = new Set([".git", "node_modules", "Intermediates.noindex", "Products", "SourcePackages", "Index.noindex", "ModuleCache.noindex", "CompilationCache.noindex", "SDKStatCaches.noindex", "Data"]);

const mtime = (path: string) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

const realpath = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const entries = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

export const defaultRoots = (env: NodeJS.ProcessEnv, workspace: string) =>
  [env.RUNNER_TEMP, join(homedir(), "Library/Developer/Xcode/DerivedData"), workspace].filter((x): x is string => !!x);

// DerivedData directories (those with Logs/Build, Logs/Test or Logs/Package) below the roots.
export const findDerivedData = (roots: ReadonlyArray<string>): Array<string> => {
  const out = new Set<string>();
  for (const root of roots) {
    for (const logs of findDirs(root, "Logs", { maxDepth: 4, skip: SKIP, limit: 100 })) {
      const names = entries(logs);
      if (names.includes("Build") || names.includes("Test") || names.includes("Package")) out.add(realpath(join(logs, "..")));
    }
  }
  return [...out];
};

export const DEFAULT_BUDGET_MS = 90_000;

const spawnXcrun = (args: ReadonlyArray<string>, timeoutMs: number) => {
  const r = spawnSync("xcrun", args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
};

// The report must not make the job much longer: xcrun calls share one budget. On a fresh runner the
// first xcrun tool can wait minutes for the CPU (a Simulator still booting), and then whatever does
// not fit is skipped. `slow` says whether that happened.
const budgeted = (run: NonNullable<CollectOptions["xcrun"]>, budgetMs: number) => {
  const deadline = Date.now() + budgetMs;
  const self = {
    slow: false,
    run: (args: ReadonlyArray<string>): string | undefined => {
      const left = deadline - Date.now();
      if (left <= 0) {
        self.slow = true;
        return undefined;
      }
      const out = run(args, left);
      if (out === undefined && Date.now() >= deadline) self.slow = true;
      return out;
    },
  };
  return self;
};

// "Xcode 27.2 Build version 27B52" from the selected Xcode's version.plist, without starting
// xcodebuild.
export const xcodeFromPlist = (env: NodeJS.ProcessEnv): string | undefined => {
  const developer = env.DEVELOPER_DIR || spawnSync("xcode-select", ["-p"], { encoding: "utf8", timeout: 10_000 }).stdout?.trim();
  if (!developer) return undefined;
  const plist = join(developer, "..", "version.plist");
  const read = (key: string) => spawnSync("plutil", ["-extract", key, "raw", "-o", "-", plist], { encoding: "utf8", timeout: 10_000 }).stdout?.trim();
  const version = read("CFBundleShortVersionString");
  const build = read("ProductBuildVersion");
  return version && build ? `Xcode ${version} Build version ${build}` : undefined;
};

const json = (text: string | undefined): unknown => {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// A result bundle's tests (absent for `xcodebuild build`) and build log.
export const readXcresult = (
  bundle: string,
  xcrun: (args: ReadonlyArray<string>) => string | undefined,
): { readonly tests: XcresultJson | undefined; readonly buildLog: XcresultBuildLog | undefined } => {
  const get = (...args: Array<string>) => json(xcrun(["xcresulttool", "get", ...args, "--path", bundle, "--compact"]));
  // Tests first: a test bundle's build log is usually also in Logs/Build.
  const summary = get("test-results", "summary") as { totalTestCount?: number } | undefined;
  const tests = summary ? (get("test-results", "tests") as { testNodes?: ReadonlyArray<unknown> } | undefined) : undefined;
  const buildLog = get("log", "--type", "build") as XcresultBuildLog | undefined;
  // xcresulttool describes a build-only bundle as a test run without tests.
  const ran = (summary?.totalTestCount ?? 0) > 0 || (tests?.testNodes?.length ?? 0) > 0;
  return {
    buildLog,
    tests:
      summary && tests && ran
        ? {
            summary: summary as XcresultJson["summary"],
            tests: tests as XcresultJson["tests"],
            actionLog: get("log", "--type", "action") as XcresultJson["actionLog"],
            buildLog: buildLog as XcresultJson["buildLog"],
          }
        : undefined,
  };
};

const jobOf = (env: NodeJS.ProcessEnv, xcode: string): CiReport["job"] => {
  const pr = /^refs\/pull\/(\d+)\//.exec(env.GITHUB_REF ?? "")?.[1];
  return {
    workflow: (env.GITHUB_WORKFLOW ?? "").slice(0, 300),
    job: (env.GITHUB_JOB ?? "").slice(0, 300),
    runId: env.GITHUB_RUN_ID ?? "",
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT ?? 1) || 1,
    sha: env.GITHUB_SHA ?? "",
    ref: env.GITHUB_REF ?? "",
    event: env.GITHUB_EVENT_NAME ?? "",
    pr: pr ? Number(pr) : null,
    runner: [env.RUNNER_ENVIRONMENT, env.RUNNER_OS, env.RUNNER_ARCH, env.ImageVersion].filter(Boolean).join(" ").slice(0, 300),
    xcode: xcode.slice(0, 300),
  };
};

// The selection the Action's main step made (`warmbuild tests --out`), when it made one.
const selectionOf = (file: string | undefined): CiReport["selection"] => {
  if (!file) return null;
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as NonNullable<CiReport["selection"]>;
    return { ...s, reason: s.reason.slice(0, 300), ids: s.ids.slice(0, MAX_SELECTION_IDS), targets: s.targets.slice(0, 500) };
  } catch {
    return null;
  }
};

// What the test-result cache did with each planned target, from the plan (`warmbuild test-cache
// plan --out`) and the test runs that started after it. A target counts as passed only when it ran
// whole in every result bundle that has it, with tests that passed and none that failed or flaked.
export const testCacheOf = (file: string | undefined, tests: ReadonlyArray<TestRun>): CiReport["testCache"] => {
  if (!file) return null;
  let p: Plan;
  try {
    p = JSON.parse(readFileSync(file, "utf8")) as Plan;
  } catch {
    return null;
  }
  if (p.version !== PLAN_VERSION) return null;
  const after = tests.filter((t) => t.startedAt >= p.createdAt);
  const targets = p.targets.slice(0, 200).map((t): TestCacheTarget => {
    const base = { target: t.target.slice(0, 300), configuration: t.configuration.slice(0, 300), key: t.key };
    if (t.reused) {
      const { key: _key, target: _target, ...from } = t.reused;
      return { ...base, status: "reused", tests: t.reused.tests, durationMs: t.reused.durationMs, from };
    }
    const runs = after.flatMap((r) => (r.bundles ?? []).filter((b) => b.name === t.bundle));
    const tests = runs.reduce((a, b) => Math.max(a, b.total), 0);
    const durationMs = runs.reduce((a, b) => a + b.ms, 0);
    if (t.scope === "partial") return { ...base, status: "partial", tests, durationMs, from: null };
    if (runs.length === 0) return { ...base, status: "unread", tests: 0, durationMs: 0, from: null };
    const passed = runs.every((b) => b.failed === 0 && b.flaky === 0 && b.passed > 0 && b.passed + b.skipped === b.total);
    return { ...base, status: passed ? "passed" : "failed", tests, durationMs, from: null };
  });
  return { off: p.off ? p.off.slice(0, 300) : null, targets };
};

// Pull request numbers in a push's commit messages: "Title (#12)" from a squash merge, "Merge pull
// request #12" from a merge commit.
export const mergedOf = (env: NodeJS.ProcessEnv): Array<number> => {
  if (env.GITHUB_EVENT_NAME !== "push" || !env.GITHUB_EVENT_PATH) return [];
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) as { commits?: Array<{ message?: string }> };
    const prs = new Set<number>();
    for (const c of event.commits ?? []) {
      const first = (c.message ?? "").split("\n")[0]!;
      const m = /^Merge pull request #(\d+)/.exec(first) ?? /\(#(\d+)\)\s*$/.exec(first);
      if (m) prs.add(Number(m[1]));
    }
    return [...prs].slice(0, 100);
  } catch {
    return [];
  }
};

const cacheOf = (statsFile: string | undefined): CiReport["cache"] => {
  if (!statsFile) return null;
  try {
    const s = JSON.parse(readFileSync(statsFile, "utf8")) as Record<string, number>;
    return {
      hits: (s.kvLocalHits ?? 0) + (s.kvRemoteHits ?? 0) + (s.kvBundleHits ?? 0),
      misses: s.kvMisses ?? 0,
      bytesDown: s.bytesDown ?? 0,
      bytesUp: s.bytesUp ?? 0,
    };
  } catch {
    return null;
  }
};

export const collect = (options: CollectOptions): CiReport => {
  const env = options.env ?? process.env;
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const tools = budgeted(options.xcrun ?? spawnXcrun, budgetMs);
  const xcrun = tools.run;
  const problems: Array<string> = [];
  const derived = findDerivedData(options.roots);

  const logs = derived
    .flatMap((dd) => entries(join(dd, "Logs/Build")).filter((f) => f.endsWith(".xcactivitylog")).map((f) => join(dd, "Logs/Build", f)))
    .filter((f) => mtime(f) >= options.since)
    .sort((a, b) => mtime(a) - mtime(b))
    .slice(-MAX_LOGS);
  const builds: Array<BuildLog> = logs.flatMap((file) => {
    try {
      return [summarizeBuild(parseActivityLog(readFileSync(file)))];
    } catch (e) {
      problems.push(`build log ${file.split("/").pop()}: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`);
      return [];
    }
  });

  const bundles = new Set<string>();
  for (const dd of derived) for (const f of entries(join(dd, "Logs/Test"))) if (f.endsWith(".xcresult")) bundles.add(realpath(join(dd, "Logs/Test", f)));
  for (const root of options.roots) for (const b of findDirs(root, ".xcresult", { maxDepth: 3, skip: SKIP, limit: 50 })) bundles.add(realpath(b));
  // Newest first, so a short budget goes to the last test run.
  const recent = [...bundles].filter((b) => mtime(b) >= options.since).sort((a, b) => mtime(b) - mtime(a)).slice(0, MAX_BUNDLES);
  const bundleTests: Array<BundleTests> = [];
  const tests = recent.flatMap((bundle) => {
    const name = bundle.split("/").pop();
    const data = readXcresult(bundle, xcrun);
    if (data.tests) bundleTests.push({ path: bundle, tests: data.tests.tests });
    if (!data.tests && !data.buildLog) {
      problems.push(
        tools.slow
          ? `result bundle ${name}: test results skipped: xcresulttool slow (budget ${Math.round(budgetMs / 1000)} s; raise it with report-budget)`
          : `result bundle ${name}: xcresulttool could not read it`,
      );
      return [];
    }
    try {
      // The build of a test action is also in Logs/Build; a build-only bundle's is not.
      if (data.buildLog?.subsections?.length) {
        const build = summarizeBuild(activityLogFromXcresult(data.buildLog));
        if (!builds.some((b) => b.title === build.title && Math.abs(b.startedAt - build.startedAt) < 5_000)) builds.push(build);
      }
      return data.tests ? [summarizeTests(data.tests)] : [];
    } catch (e) {
      problems.push(`result bundle ${name}: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`);
      return [];
    }
  });
  builds.sort((a, b) => a.startedAt - b.startedAt);
  const typecheck = finishTypecheck(builds, options.workspace, env.WARMBUILD_TYPECHECK);
  tests.sort((a, b) => a.startedAt - b.startedAt);

  // Crash reports, symbolicated here; nothing runs when no test crashed and macOS wrote no report.
  const crash = collectCrashes({
    since: options.since,
    bundles: bundleTests,
    products: derived.map((dd) => join(dd, "Build/Products")),
    tmp: join(env.RUNNER_TEMP || tmpdir(), `warmbuild-crashes-${process.pid}`),
    xcrun,
    ...(options.diagnosticReports ? { diagnosticReports: options.diagnosticReports } : {}),
  });
  problems.push(...crash.problems);
  if (crash.crashes.length > 0 && tools.slow) problems.push("crash reports: symbolication cut short: report budget used up (raise report-budget)");

  const xcode = ((options.xcrun ? undefined : xcodeFromPlist(env)) ?? xcrun(["xcodebuild", "-version"]) ?? "").trim().split("\n").join(" ");
  const report: CiReport = {
    version: 1,
    job: jobOf(env, xcode),
    // Without a start time (outside the Action) the job starts with its first build.
    startedAt: Math.round(options.since || Math.min(...builds.map((b) => b.startedAt), ...tests.map((t) => t.startedAt), options.now ?? Date.now())),
    finishedAt: Math.round(options.now ?? Date.now()),
    cache: cacheOf(options.statsFile),
    builds: typecheck.builds,
    tests,
    catalogs: scanCatalogs(options.workspace),
    cars: findCars(derived.map((dd) => join(dd, "Build/Products"))),
    selection: selectionOf(env.WARMBUILD_SELECTION),
    merged: mergedOf(env),
    testCache: testCacheOf(env.WARMBUILD_TEST_CACHE, tests),
    ...(crash.crashes.length > 0 ? { crashes: crash.crashes } : {}),
    typecheck: typecheck.run,
    changes: typecheck.changed ? { swift: typecheck.changed } : null,
    modules: env.GITHUB_EVENT_NAME === "push" ? modulesOf(options.workspace, problems) : null,
    packages: packagesOf(derived, options.since, options.workspace, problems),
    environment: {
      image: env.ImageVersion?.slice(0, 300) || null,
      imageOs: env.ImageOS?.slice(0, 300) || null,
      runtimes: [...new Set(tests.flatMap((t) => (t.runtime ? [t.runtime] : [])))].slice(0, 10),
    },
    problems: problems.slice(0, 20),
  };
  return fit(report);
};

const withoutText = ({ text: _text, ...c }: Crash): Crash => c;

// Union of intervals, in ms.
const covered = (spans: ReadonlyArray<readonly [number, number]>) => {
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
};

const FETCH = /^(Fetching from|Updating from|Cloning|Creating working copy of package|Checking out)\b/;

// Swift package resolution in this job: Logs/Package (one log per resolve, sections per package:
// "Fetching from <url>", "Creating working copy of package", "Checking out <version> of package"),
// and how many pins are remote (from the checkout's Package.resolved files, else SourcePackages).
export const packagesOf = (derived: ReadonlyArray<string>, since: number, workspace: string, problems: Array<string>): CiReport["packages"] => {
  const logs = derived.flatMap((dd) => entries(join(dd, "Logs/Package")).filter((f) => f.endsWith(".xcactivitylog")).map((f) => join(dd, "Logs/Package", f))).filter((f) => mtime(f) >= since);
  let resolveMs: number | null = null;
  let fetchMs: number | null = null;
  for (const file of logs.slice(-20)) {
    try {
      const log = parseActivityLog(readFileSync(file));
      resolveMs = (resolveMs ?? 0) + Math.max(0, (log.end - log.start) * 1000);
      const spans = log.sections.filter((s) => FETCH.test(s.title)).map((s) => [s.start * 1000, s.end * 1000] as const);
      fetchMs = (fetchMs ?? 0) + covered(spans);
    } catch (e) {
      problems.push(`package log ${file.split("/").pop()}: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`);
    }
  }
  const remotePins = remotePinsOf(workspace, derived);
  if (resolveMs === null && remotePins === null) return null;
  return { resolveMs: resolveMs === null ? null : Math.round(resolveMs), fetchMs: fetchMs === null ? null : Math.round(fetchMs), remotePins };
};

const remoteKinds = (json: unknown): Array<string> | null => {
  const j = json as { pins?: Array<{ kind?: string; location?: string }>; object?: { pins?: Array<{ repositoryURL?: string }>; dependencies?: Array<{ packageRef?: { kind?: string; location?: string; identity?: string } }> } };
  if (Array.isArray(j?.pins)) return j.pins.filter((p) => p.kind === "remoteSourceControl" || /^(https?:|git@|ssh:)/.test(p.location ?? "")).map((p) => p.location ?? "");
  if (Array.isArray(j?.object?.pins)) return j.object.pins.filter((p) => /^(https?:|git@|ssh:)/.test(p.repositoryURL ?? "")).map((p) => p.repositoryURL ?? "");
  if (Array.isArray(j?.object?.dependencies)) return j.object.dependencies.filter((d) => d.packageRef?.kind === "remoteSourceControl").map((d) => d.packageRef?.location ?? d.packageRef?.identity ?? "");
  return null;
};

const remotePinsOf = (workspace: string, derived: ReadonlyArray<string>): number | null => {
  const r = spawnSync("git", ["-C", workspace, "ls-files", "-z", "--", "*Package.resolved"], { encoding: "utf8", timeout: 20_000 });
  const files = r.status === 0 ? r.stdout.split("\0").filter(Boolean).filter((f) => !/(^|\/)(\.build|Pods|Carthage|node_modules)\//.test(f)) : [];
  const pins = new Set<string>();
  let read = false;
  for (const f of files.slice(0, 20)) {
    const kinds = remoteKinds(json(readText(join(workspace, f))));
    if (kinds) (read = true), kinds.forEach((k) => pins.add(k.toLowerCase().replace(/\.git$/, "")));
  }
  if (!read)
    for (const dd of derived) {
      const kinds = remoteKinds(json(readText(join(dd, "SourcePackages/workspace-state.json"))));
      if (kinds) (read = true), kinds.forEach((k) => pins.add(k.toLowerCase().replace(/\.git$/, "")));
    }
  return read ? pins.size : null;
};

const readText = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

// The biggest modules' structure, from the checkout as it is (no history needed).
const modulesOf = (workspace: string, problems: Array<string>) => {
  try {
    const r = spawnSync("git", ["-C", workspace, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 30_000 });
    if (r.status !== 0) return null;
    const read = (p: string) => {
      try {
        return readFileSync(join(workspace, p), "utf8");
      } catch {
        return null;
      }
    };
    return moduleStructure(r.stdout.split("\0").filter(Boolean), read);
  } catch (e) {
    problems.push(`module structure: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`);
    return null;
  }
};

// Drops detail until the report fits the upload limit.
export const fit = (report: CiReport): CiReport => {
  const size = (r: CiReport) => Buffer.byteLength(JSON.stringify(r));
  let r = report;
  if (size(r) <= MAX_REPORT_BYTES) return r;
  // Crash texts are the largest part; the first two stay longest.
  if (r.crashes?.some((c) => c.text)) {
    r = { ...r, crashes: r.crashes.map((c, i) => (i < 2 ? c : withoutText(c))) };
    if (size(r) <= MAX_REPORT_BYTES) return r;
    r = { ...r, crashes: r.crashes!.map(withoutText) };
    if (size(r) <= MAX_REPORT_BYTES) return r;
  }
  r = { ...r, builds: r.builds.map((b) => ({ ...b, slowTasks: b.slowTasks.slice(0, 10), rules: b.rules.slice(0, 20), targets: b.targets.slice(0, 30), ...(b.typecheck ? { typecheck: b.typecheck.slice(0, 30) } : {}) })) };
  if (size(r) <= MAX_REPORT_BYTES) return r;
  r = { ...r, tests: r.tests.map((t) => ({ ...t, cases: t.cases.slice(0, 20) })) };
  if (size(r) <= MAX_REPORT_BYTES) return r;
  r = { ...r, builds: r.builds.slice(-5), tests: r.tests.slice(-5), catalogs: r.catalogs.slice(0, 10) };
  if (size(r) <= MAX_REPORT_BYTES) return r;
  r = { ...r, modules: r.modules ? r.modules.slice(0, 3).map((m) => ({ ...m, candidates: m.candidates.slice(0, 6) })) : null };
  if (size(r) <= MAX_REPORT_BYTES || !r.selection) return r;
  return { ...r, selection: null };
};

const SPLIT_LABELS: Record<string, string> = {
  compile: "Compile",
  cache: "Cache",
  assets: "Asset catalogs",
  link: "Link",
  scripts: "Scripts",
  other: "Other build tasks",
  tests: "Tests",
  waiting: "Waiting (Simulator, teardown)",
  outside: "Outside Xcode",
};

// The job summary: where the time went and what to fix, from this job alone.
// `history`: what the repository's earlier jobs say, when the post step could ask (baselines for the
// type-check times).
export interface History {
  readonly typecheckBaselines: ReadonlyArray<TypecheckBaseline> | null;
  // What the jobs before this one ran on (Environment.ts).
  readonly environment?: EnvironmentView | null | undefined;
}

// Against the jobs before it: a new Xcode, runner image or Simulator runtime, and what it means here.
export const environmentNotice = (report: CiReport, history: History | null): string | null => {
  const seen = history?.environment?.seen;
  if (!seen) return null;
  const changes = environmentChanges(seen, environmentOf(report));
  if (changes.length === 0) return null;
  return changeText(changes, { xcode: report.job.xcode || null, hitRate: hitRateOf(report), before: history?.environment?.recentHitRate ?? null, testCache: !!report.testCache });
};

export const markdown = (report: CiReport, extra: ReadonlyArray<Finding> = findings([report]), history: History | null = null): string => {
  const split = timeSplit(report);
  const total = report.finishedAt - report.startedAt;
  const lines = ["### Where this job's minutes went", "", "| | Time | Share |", "| --- | ---: | ---: |"];
  for (const [k, v] of Object.entries(split)) {
    if (v < 500) continue;
    lines.push(`| ${SPLIT_LABELS[k] ?? k} | ${seconds(v)} | ${total > 0 ? Math.round((v / total) * 100) : 0}% |`);
  }
  lines.push(`| **Job (from the Warmbuild step)** | **${seconds(total)}** | |`, "");
  const notice = environmentNotice(report, history);
  if (notice) lines.push(`> [!NOTE]\n> ${notice}`, "");
  const hits = report.builds.reduce((a, b) => a + b.cacheHits, 0);
  const misses = report.builds.reduce((a, b) => a + b.cacheMisses, 0);
  const cacheability = jobCacheability(report.builds);
  const notCached =
    cacheability && cacheability.uncacheable > 0
      ? ` ${cacheability.uncacheable} of ${cacheability.cacheable + cacheability.uncacheable} compile tasks (${Math.round((cacheability.uncacheable / (cacheability.cacheable + cacheability.uncacheable)) * 100)}%) could not use the cache${cacheability.reasons.length ? "; see the findings" : ""}.`
      : "";
  if (hits + misses > 0 || notCached) lines.push(`Xcode compilation cache: ${hits} hits, ${misses} misses (${hits + misses > 0 ? Math.round((hits / (hits + misses)) * 100) : 0}%).${notCached}`, "");
  const p = report.packages;
  if (p?.resolveMs != null && p.resolveMs >= 1000)
    lines.push(`Swift packages: resolved in ${seconds(p.resolveMs)}${p.fetchMs ? `, ${seconds(p.fetchMs)} of it fetching and checking out` : ""}${p.remotePins != null ? ` (${p.remotePins} remote)` : ""}.`, "");
  for (const t of report.tests) {
    lines.push(`${t.title} on ${t.destination || "?"}: ${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped${t.flaky ? `, ${t.flaky} flaky` : ""}; tests ${seconds(t.testMs)}, waiting ${seconds(t.waitMs)} before and ${seconds(t.afterMs)} after.`);
  }
  if (report.tests.length) lines.push("");
  if (extra.length) {
    lines.push("#### Findings", "");
    for (const f of extra) {
      lines.push(`- **${f.title}**${f.saveMs ? ` — fix it and save about ${seconds(f.saveMs)} per build` : ""}. ${f.detail} ${f.fix}`);
      for (const i of f.items.slice(0, 5)) lines.push(`  - \`${i.name}\`: ${i.value}`);
    }
    lines.push("");
  }
  const typecheck = typecheckMarkdown(report, history?.typecheckBaselines ?? null);
  if (typecheck) lines.push(typecheck);
  if (report.problems.length) lines.push(`<details><summary>Not read</summary>\n\n${report.problems.map((p) => `- ${p}`).join("\n")}\n\n</details>`, "");
  return lines.join("\n");
};
