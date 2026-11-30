// Measured builds of public apps, from the public repository github.com/warmbuild/bench. A fresh
// runner builds each commit from the remote cache that another runner filled, and is compared
// with the same build without Warmbuild, measured one of two ways (`BenchMethod`). The landing
// page's scoreboard and race, the guides, the FAQ and the agent files are rendered from this
// list: add a project only with its runs.

/** A median over the rounds (for two rounds, their average), with the lowest and highest. */
export interface Spread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

/**
 * How the build without Warmbuild was measured. `two-runners`: on another fresh runner of the
 * same type, nine rounds, iOS apps. `same-runner`: on the fresh runner itself, after its build
 * from the cache and with DerivedData and every cache wiped, two rounds, macOS apps.
 */
export type BenchMethod = "two-runners" | "same-runner";

export interface Benchmark {
  /** The app, as its own repository names it. */
  readonly project: string;
  readonly method: BenchMethod;
  readonly repo: string;
  /** The commit that was built, so anyone can build the same thing. */
  readonly commit: string;
  /** `xcodebuild build` without Warmbuild, in seconds: what it has today. */
  readonly withoutS: Spread;
  /** The same build on another fresh runner, at another checkout path, from the remote cache. */
  readonly cachedS: Spread;
  /** Each round's without ÷ cached: its median and range. */
  readonly speedup: Spread;
  /** With two rounds, each round's speedup as measured, for the card to name both. */
  readonly roundSpeedups?: ReadonlyArray<number>;
  /** Hits among xcodebuild's "Cache hit" / "Cache miss" lines in the cached build, in percent. */
  readonly hitRate: number;
  /** The counts behind the hit rate, as the bench reports them. */
  readonly hits: string;
  /** Why this project gains less than the others, when it does. */
  readonly note?: string;
}

export const BENCH_REPO = "https://github.com/warmbuild/bench";

interface MethodFacts {
  readonly rounds: number;
  /** What the figures are over the rounds. */
  readonly statistic: "median" | "average";
  readonly dates: string;
  readonly xcode: string;
  readonly runner: string;
  readonly platform: string;
  readonly build: string;
}

/** Each method's facts (the bench repository's bench.yml and repos.json). */
export const BENCH_METHODS: Readonly<Record<BenchMethod, MethodFacts>> = {
  "two-runners": {
    rounds: 9,
    statistic: "median",
    dates: "19 and 21 November 2026",
    xcode: "Xcode 27.2",
    runner: "GitHub-hosted macOS arm64 runners, standard size",
    platform: "iOS Simulator",
    build: "`xcodebuild build`, Debug, iOS Simulator, generic destination, code signing off",
  },
  "same-runner": {
    rounds: 2,
    statistic: "average",
    dates: "24 November 2026",
    xcode: "Xcode 27.2",
    runner: "GitHub-hosted `xcode-27` arm64 runners",
    platform: "macOS",
    build: "`xcodebuild build`, Debug, macOS, generic destination, code signing off",
  },
};

/**
 * How much of an `xcodebuild test` step is compiling, seen on two projects: build-for-testing,
 * then test-without-building, on one GitHub runner without Warmbuild. What we have seen, not a
 * figure for any other repository.
 */
export const TEST_COMPILE_RUN = "https://github.com/warmbuild/bench/actions/runs/45091480878";
export const TEST_COMPILE_SHARES = [
  { project: "Orchard", compileSec: 405, testStepSec: 431 },
  // Some of Snapzy's tests failed on the runner, so its test time is approximate.
  { project: "Snapzy", compileSec: 362, testStepSec: 569, approximate: true },
] as const;
/** Orchard's whole test step with Warmbuild warm on the same runner, against 431 s cold. */
export const TEST_STEP_WARM = { project: "Orchard", coldSec: 431, warmSec: 153 } as const;

/** One kind of task in `-showBuildTimingSummary`, its seconds summed across cores. */
export interface MacTaskWork {
  readonly kind: string;
  readonly withoutS: number;
  readonly cachedS: number;
  /** Rounded in the summary we read, so shown with "about". */
  readonly approximate?: boolean;
}

/**
 * One build on a developer's Mac, with and without Warmbuild, measured by the owner on their own
 * app (private, so it is described, not named). Unlike the fresh-runner figures above, this one is
 * about the Mac's CPU: a single build is barely faster in wall time, but it does far less work,
 * which is what several agents or worktrees building at once compete for.
 */
/** Swift compiling, the work the cache serves; shown on its own as a detail. */
export const MAC_SWIFT_COMPILE: MacTaskWork = { kind: "SwiftCompile", withoutS: 251, cachedS: 16 };

export const MAC_BUILD = {
  app: "a 58-module iOS app",
  date: "30 November 2026",
  client: "1.14.2",
  xcode: "Xcode 27.2",
  build: "`xcodebuild build-for-testing`, clean DerivedData each time",
  /** Where the CPU work comes from. */
  workSource: "every task in `-showBuildTimingSummary`, summed across cores",
  withoutWallS: 79,
  cachedWallS: 73,
  /** Every task of the build: the sum of `tasks` below. */
  withoutWorkS: 401,
  cachedWorkS: 164,
  tasksFromCache: 1393,
  tasksTotal: 1394,
  tasks: [
    MAC_SWIFT_COMPILE,
    { kind: "SwiftDriver", withoutS: 65, cachedS: 93 },
    { kind: "SwiftEmitModule", withoutS: 31, cachedS: 1 },
    { kind: "ExtractAppIntentsMetadata", withoutS: 15, cachedS: 17 },
    { kind: "Ld (linking)", withoutS: 11, cachedS: 14 },
    { kind: "Resources", withoutS: 28, cachedS: 23, approximate: true },
  ] satisfies ReadonlyArray<MacTaskWork>,
};

/** The Mac's CPU work without Warmbuild over with it, one decimal: "2.4×". */
export const macWorkRatio = () => `${(MAC_BUILD.withoutWorkS / MAC_BUILD.cachedWorkS).toFixed(1)}×`;

/** "1,393 of 1,394" */
export const macTasksText = () =>
  `${MAC_BUILD.tasksFromCache.toLocaleString("en-US")} of ` +
  `${MAC_BUILD.tasksTotal.toLocaleString("en-US")}`;

/** The Mac measurement in one paragraph, for llms.txt and llms-full.txt. */
export const macBuildText = () =>
  `On a Mac (${MAC_BUILD.app}, ${MAC_BUILD.xcode}, client ${MAC_BUILD.client}, ` +
  `${MAC_BUILD.date}; ${MAC_BUILD.build}): about half the CPU work per build, ` +
  `${macWorkRatio()} less (${MAC_BUILD.withoutWorkS} s without Warmbuild, ` +
  `${MAC_BUILD.cachedWorkS} s reading the cache CI filled; ${MAC_BUILD.workSource}); ` +
  `${macTasksText()} compile tasks came from the cache, and Swift compiling fell from ` +
  `${MAC_SWIFT_COMPILE.withoutS} s to ${MAC_SWIFT_COMPILE.cachedS} s. Wall time was ` +
  `${MAC_BUILD.withoutWallS} s and ${MAC_BUILD.cachedWallS} s: one build on a fast Mac is not ` +
  `much faster; the gain shows when several agents, worktrees or builds run at once.`;

/** Build work the compilation cache does not serve: why every hit is not a tenfold build. */
const NOT_CACHED =
  "package resolution, asset catalogs, storyboards, script phases, dependency scanning and linking";

export const BENCHMARKS: ReadonlyArray<Benchmark> = [
  {
    project: "IceCubes",
    method: "two-runners",
    repo: "https://github.com/Dimillian/IceCubesApp",
    commit: "98098b9c4b5928f89f338203193c2bf40ab7f38c",
    withoutS: { median: 484, min: 312, max: 674 },
    cachedS: { median: 252, min: 183, max: 301 },
    speedup: { median: 2.16, min: 1.14, max: 3.68 },
    hitRate: 100,
    hits: "about 2,600 in every round, with at most one miss",
  },
  {
    project: "Wikipedia iOS",
    method: "two-runners",
    repo: "https://github.com/wikimedia/wikipedia-ios",
    commit: "7fda4f243532999f4919a6c79b6571ce5d4f7fa5",
    withoutS: { median: 517, min: 330, max: 582 },
    cachedS: { median: 276, min: 190, max: 326 },
    speedup: { median: 1.93, min: 1.14, max: 2.77 },
    hitRate: 100,
    hits: "1938 of 1938 in seven of nine rounds; 18 and 1 misses in the other two",
  },
  // Runs 45512825302 and 45512855861: without Warmbuild 405 and 459 s, cached 109 and 137 s.
  {
    project: "Snapzy",
    method: "same-runner",
    repo: "https://github.com/duongductrong/Snapzy",
    commit: "7c7f41c52aa6521b5f44a18e3f70db1ebe3a7c90",
    withoutS: { median: 432, min: 405, max: 459 },
    cachedS: { median: 123, min: 109, max: 137 },
    speedup: { median: 3.53, min: 3.35, max: 3.72 },
    roundSpeedups: [3.72, 3.35],
    hitRate: 100,
    hits: "1039 and 1034, no misses",
  },
  // The same runs: without Warmbuild 898 and 742 s, from the cache 286 and 271 s.
  {
    project: "Orchard",
    method: "same-runner",
    repo: "https://github.com/andrew-waters/orchard",
    commit: "977e839839e7f39fb24854b8e8e1b1c7ae0ec6cc",
    withoutS: { median: 820, min: 742, max: 898 },
    cachedS: { median: 278.5, min: 271, max: 286 },
    speedup: { median: 2.94, min: 2.74, max: 3.14 },
    roundSpeedups: [3.14, 2.74],
    hitRate: 100,
    hits: "3125 in each round, no misses",
  },
];

/**
 * The figures the checkup's estimate for someone's repository rests on: the nine-round medians
 * only. A two-round figure is shown on its card, but does not drive a promise about another repo.
 */
export const CHECKUP_BENCHMARKS = BENCHMARKS.filter((bench) => bench.method === "two-runners");

/** The two runs behind the same-runner figures. */
export const SAME_RUNNER_RUNS = [
  "https://github.com/warmbuild/bench/actions/runs/45512825302",
  "https://github.com/warmbuild/bench/actions/runs/45512855861",
] as const;

const methodOf = (bench: Benchmark) => BENCH_METHODS[bench.method];

/** "median of 9 rounds", "average of 2 rounds". */
export const roundsText = (bench: Benchmark) =>
  `${methodOf(bench).statistic} of ${methodOf(bench).rounds} rounds`;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const times = (speedup: number) => `${speedup.toFixed(1)}×`;

/** Whole seconds: a two-round average can end in a half. */
const secondsText = (value: number) => `${Math.round(value)} s`;

const spreadText = (spread: Spread) =>
  `${secondsText(spread.median)} (${spread.min}–${spread.max})`;

const speedupText = (spread: Spread) =>
  `${times(spread.median)} (${times(spread.min)}–${times(spread.max)})`;

const shortCommit = (commit: string) => commit.slice(0, 7);

const commitUrl = (bench: Benchmark) => `${bench.repo}/commit/${bench.commit}`;

/** "9, median" or "2: 3.7× and 3.4×": with two rounds, both are named. */
const roundsCell = (bench: Benchmark) =>
  bench.roundSpeedups
    ? `${methodOf(bench).rounds}: ${bench.roundSpeedups.map(times).join(" and ")}`
    : `${methodOf(bench).rounds}, ${methodOf(bench).statistic}`;

const tableRow = (bench: Benchmark) =>
  `<tr><td><a href="${escapeHtml(bench.repo)}" rel="noopener">${escapeHtml(bench.project)}</a> ` +
  `<a href="${escapeHtml(commitUrl(bench))}" rel="noopener"><code>${shortCommit(bench.commit)}` +
  `</code></a></td><td>${methodOf(bench).platform}</td><td>${roundsCell(bench)}</td>` +
  `<td>${spreadText(bench.withoutS)}</td><td>${spreadText(bench.cachedS)}</td>` +
  `<td>${speedupText(bench.speedup)}</td><td>${bench.hitRate}%</td></tr>`;

/** The figures as one table, for the guides that tell how they were measured. */
export const benchmarksTableHtml = () =>
  `<div class="card"><div class="tbl-wrap"><table class="tbl">` +
  `<caption class="sr-only">Fresh-runner builds with and without Warmbuild</caption>` +
  `<thead><tr><th scope="col">App and commit</th><th scope="col">Built for</th>` +
  `<th scope="col">Rounds</th><th scope="col">Without Warmbuild</th>` +
  `<th scope="col">Fresh runner, remote cache</th><th scope="col">Speedup</th>` +
  `<th scope="col">Compile tasks hit</th></tr></thead>` +
  `<tbody>${BENCHMARKS.map(tableRow).join("")}</tbody></table></div></div>`;

const IOS = BENCH_METHODS["two-runners"];
const MACOS = BENCH_METHODS["same-runner"];

/** Rounds, dates and Xcode, for the sentences that quote the figures. */
export const benchmarksScope = () =>
  `iOS apps: medians of ${IOS.rounds} rounds, ${IOS.dates}; macOS apps: averages of ` +
  `${MACOS.rounds} rounds, ${MACOS.dates}, against the build without Warmbuild on the same ` +
  `runner; GitHub-hosted runners with ${IOS.xcode}`;

/** What each round's three runners do. */
const METHOD_RUNNERS =
  "Each round, one fresh runner builds the commit without Warmbuild; another fills the cache; " +
  "a third, at another checkout path, builds the commit from the remote cache alone, with its " +
  "Swift packages restored by the Action. Every build starts once the runner has settled " +
  "after boot.";

const METHOD_SPEEDUP = "The speedup is the median of the rounds’ ratios.";

/** The macOS apps' comparison, and why its ratio can only understate the gain. */
const METHOD_SAME_RUNNER =
  "For the macOS apps, the fresh runner then builds the commit again without Warmbuild, last, " +
  "with DerivedData, Xcode’s cache and SwiftPM’s caches wiped. It still finds the SDK and the " +
  "sources in the file cache, which can only make it faster, so the ratio is a lower bound.";

const METHOD_NETNEWSWIRE =
  "The bench also builds NetNewsWire, a short build in which a generated file changes every " +
  "time, so 58 of its compiles never hit and it gains far less; its runs are in the bench " +
  "repository too.";

const METHOD_STEPS = `${METHOD_RUNNERS} ${METHOD_SPEEDUP} ${METHOD_SAME_RUNNER} ${METHOD_NETNEWSWIRE}`;

const benchLine = (bench: Benchmark) =>
  `- ${bench.project} (${methodOf(bench).platform}; ${bench.repo}, commit ` +
  `${shortCommit(bench.commit)}; ${roundsText(bench)}): without Warmbuild ` +
  `${spreadText(bench.withoutS)}; a fresh runner from the remote cache ` +
  `${spreadText(bench.cachedS)}; ${speedupText(bench.speedup)}; ${bench.hitRate}% of compile ` +
  `tasks hit (${bench.hits}).${bench.note ? ` ${bench.note}` : ""}`;

const methodText = () =>
  `iOS apps: ${IOS.rounds} rounds, ${IOS.dates}; medians with the range of the rounds; ` +
  `${IOS.build}; ${IOS.runner}. macOS apps: ${MACOS.rounds} rounds, ${MACOS.dates} ` +
  `(${SAME_RUNNER_RUNS.join(", ")}); the average, with both rounds; ${MACOS.build}; ` +
  `${MACOS.runner}. ${IOS.xcode}. ${METHOD_STEPS} Full ` +
  `builds where nothing changed, the best case for a cache. The cache does not serve ` +
  `${NOT_CACHED}, so 100% hits is not a tenfold build. Workflow and runs: ${BENCH_REPO}`;

/** The same figures for llms-full.txt; empty while there are none. */
export const benchmarksText = () => {
  if (BENCHMARKS.length === 0) return "";
  const lines = BENCHMARKS.map(benchLine).join("\n");
  return (
    `## Measured on public apps\n\n${lines}\n\n${methodText()}\n\n` +
    `## Measured on a Mac\n\n${macBuildText()}\n\n`
  );
};

/** One sentence for the FAQ and llms.txt. */
export const benchmarksSummary = () =>
  BENCHMARKS.map(
    (bench) =>
      `${bench.project}: ${secondsText(bench.withoutS.median)} without Warmbuild, ` +
      `${secondsText(bench.cachedS.median)} on a fresh runner from the cache ` +
      `(${times(bench.speedup.median)}, ${roundsText(bench)})`,
  ).join("; ");

/** The lowest and highest card figures, "1.9–3.5×": a range, never "up to". */
export const speedupRange = () => {
  const medians = BENCHMARKS.map((bench) => Number(bench.speedup.median.toFixed(1)));
  return `${Math.min(...medians).toFixed(1)}–${Math.max(...medians).toFixed(1)}×`;
};
