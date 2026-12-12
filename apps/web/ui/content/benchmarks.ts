import { macBuildText } from "./mac-benchmark.ts";

export interface Spread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

export type BenchMethod = "two-runners" | "same-runner";

export interface Benchmark {
  readonly project: string;
  readonly method: BenchMethod;
  readonly repo: string;
  readonly commit: string;
  readonly withoutS: Spread;
  readonly cachedS: Spread;
  readonly speedup: Spread;
  readonly roundSpeedups?: ReadonlyArray<number>;
  readonly hitRate: number;
  readonly hits: string;
  readonly note?: string;
}

export const BENCH_REPO = "https://github.com/warmbuild/bench";

interface MethodFacts {
  readonly rounds: number;
  readonly statistic: "median" | "average";
  readonly dates: string;
  readonly xcode: string;
  readonly runner: string;
  readonly platform: string;
  readonly build: string;
}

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

export const TEST_COMPILE_RUN = "https://github.com/warmbuild/bench/actions/runs/45091480878";
export const TEST_COMPILE_SHARES = [
  { project: "Orchard", compileSec: 405, testStepSec: 431 },
  { project: "Snapzy", compileSec: 362, testStepSec: 569, approximate: true },
] as const;
export const TEST_STEP_WARM = { project: "Orchard", coldSec: 431, warmSec: 153 } as const;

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

export const CHECKUP_BENCHMARKS = BENCHMARKS.filter((bench) => bench.method === "two-runners");

export const SAME_RUNNER_RUNS = [
  "https://github.com/warmbuild/bench/actions/runs/45512825302",
  "https://github.com/warmbuild/bench/actions/runs/45512855861",
] as const;

const methodOf = (bench: Benchmark) => BENCH_METHODS[bench.method];

export const roundsText = (bench: Benchmark) =>
  `${methodOf(bench).statistic} of ${methodOf(bench).rounds} rounds`;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const times = (speedup: number) => `${speedup.toFixed(1)}×`;

const secondsText = (value: number) => `${Math.round(value)} s`;

const spreadText = (spread: Spread) =>
  `${secondsText(spread.median)} (${spread.min}–${spread.max})`;

const speedupText = (spread: Spread) =>
  `${times(spread.median)} (${times(spread.min)}–${times(spread.max)})`;

const shortCommit = (commit: string) => commit.slice(0, 7);

const commitUrl = (bench: Benchmark) => `${bench.repo}/commit/${bench.commit}`;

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

export const benchmarksScope = () =>
  `iOS apps: medians of ${IOS.rounds} rounds, ${IOS.dates}; macOS apps: averages of ` +
  `${MACOS.rounds} rounds, ${MACOS.dates}, against the build without Warmbuild on the same ` +
  `runner; GitHub-hosted runners with ${IOS.xcode}`;

const METHOD_RUNNERS =
  "Each round, one fresh runner builds the commit without Warmbuild; another fills the cache; " +
  "a third, at another checkout path, builds the commit from the remote cache alone, with its " +
  "Swift packages restored by the Action. Every build starts once the runner has settled " +
  "after boot.";

const METHOD_SPEEDUP = "The speedup is the median of the rounds’ ratios.";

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

export const benchmarksText = () => {
  if (BENCHMARKS.length === 0) return "";
  const lines = BENCHMARKS.map(benchLine).join("\n");
  return (
    `## Measured on public apps\n\n${lines}\n\n${methodText()}\n\n` +
    `## Measured on a Mac\n\n${macBuildText()}\n\n`
  );
};

export const benchmarksSummary = () =>
  BENCHMARKS.map(
    (bench) =>
      `${bench.project}: ${secondsText(bench.withoutS.median)} without Warmbuild, ` +
      `${secondsText(bench.cachedS.median)} on a fresh runner from the cache ` +
      `(${times(bench.speedup.median)}, ${roundsText(bench)})`,
  ).join("; ");

export const speedupRange = () => {
  const medians = BENCHMARKS.map((bench) => Number(bench.speedup.median.toFixed(1)));
  return `${Math.min(...medians).toFixed(1)}–${Math.max(...medians).toFixed(1)}×`;
};
