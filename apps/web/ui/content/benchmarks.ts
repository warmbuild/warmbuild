// Measured builds of public apps, from the public repository github.com/warmbuild/bench. In each
// round one fresh runner builds the commit without Warmbuild, and another fresh runner builds it
// from the remote cache that a third runner filled. Hosted runners of one type differ by up to a
// factor of two, so single rounds scatter widely; the figures are medians over the rounds, with
// their range. The landing page's section, the FAQ and the agent files are rendered from this
// list, and the section is left out while it is empty, so nothing is published before a run backs
// it: add a project only with its runs.

/** A median over the rounds, with the lowest and highest round. */
export interface Spread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

export interface Benchmark {
  /** The app, as its own repository names it. */
  readonly project: string;
  readonly repo: string;
  /** The commit that was built, so anyone can build the same thing. */
  readonly commit: string;
  /** `xcodebuild build` without Warmbuild on a fresh runner, in seconds: what it has today. */
  readonly withoutS: Spread;
  /** The same build on another fresh runner, at another checkout path, from the remote cache. */
  readonly cachedS: Spread;
  /** Each round's without ÷ cached: its median and range. */
  readonly speedup: Spread;
  /** Hits among xcodebuild's "Cache hit" / "Cache miss" lines in the cached build, in percent. */
  readonly hitRate: number;
  /** The counts behind the hit rate, as the bench reports them. */
  readonly hits: string;
  /** Why this project gains less than the others, when it does. */
  readonly note?: string;
}

export const BENCH_REPO = "https://github.com/warmbuild/bench";

/** One method for every project (the bench repository's bench.yml). */
export const BENCH_METHOD = {
  rounds: 9,
  dates: "19 and 21 November 2026",
  xcode: "Xcode 27.2",
  runner: "GitHub-hosted macOS arm64 runners, standard size",
  build: "`xcodebuild build`, Debug, iOS Simulator, generic destination, code signing off",
} as const;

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

/** Build work the compilation cache does not serve: why every hit is not a tenfold build. */
const NOT_CACHED =
  "package resolution, asset catalogs, storyboards, script phases, dependency scanning and linking";

export const BENCHMARKS: ReadonlyArray<Benchmark> = [
  {
    project: "IceCubes",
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
    repo: "https://github.com/wikimedia/wikipedia-ios",
    commit: "7fda4f243532999f4919a6c79b6571ce5d4f7fa5",
    withoutS: { median: 517, min: 330, max: 582 },
    cachedS: { median: 276, min: 190, max: 326 },
    speedup: { median: 1.93, min: 1.14, max: 2.77 },
    hitRate: 100,
    hits: "1938 of 1938 in seven of nine rounds; 18 and 1 misses in the other two",
  },
];

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** `code` spans in the method text, as on the rest of the page. */
const inlineCode = (text: string) => escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");

const times = (speedup: number) => `${speedup.toFixed(1)}×`;

const spreadText = (spread: Spread) => `${spread.median} s (${spread.min}–${spread.max})`;

const speedupText = (spread: Spread) =>
  `${times(spread.median)} (${times(spread.min)}–${times(spread.max)})`;

const shortCommit = (commit: string) => commit.slice(0, 7);

const commitUrl = (bench: Benchmark) => `${bench.repo}/commit/${bench.commit}`;

const row = (label: string, value: string) =>
  `<tr><th scope="row">${label}</th><td>${value}</td></tr>`;

const noteHtml = (bench: Benchmark) =>
  bench.note ? `<p class="bench-note">${inlineCode(bench.note)}</p>` : "";

/**
 * One build's median time as a bar, its length relative to the slower build. The markup is the
 * finished race: landing/bench-race.ts replays it from zero when the card comes into view.
 */
const raceRow = (label: string, seconds: number, slowest: number, run: "cold" | "warm") =>
  `<div class="race-row" data-run="${run}"><dt>${label}</dt>` +
  `<dd data-seconds="${seconds}">${seconds} s</dd>` +
  `<dd class="race-track" aria-hidden="true"><i style="--w: ${(seconds / slowest).toFixed(3)}">` +
  `</i></dd></div>`;

const race = (bench: Benchmark) => {
  const slowest = Math.max(bench.withoutS.median, bench.cachedS.median);
  return (
    `<dl class="race" data-race>` +
    raceRow("Without Warmbuild", bench.withoutS.median, slowest, "cold") +
    raceRow("With Warmbuild", bench.cachedS.median, slowest, "warm") +
    `</dl>`
  );
};

const benchCard = (bench: Benchmark) =>
  `<figure class="bench-card"><figcaption><a href="${escapeHtml(bench.repo)}" rel="noopener">` +
  `${escapeHtml(bench.project)}</a><a class="bench-commit" href="${escapeHtml(commitUrl(bench))}" ` +
  `rel="noopener">${shortCommit(bench.commit)}</a></figcaption>` +
  `<p class="bench-fig"><b data-speedup>${times(bench.speedup.median)}</b><span>faster on a ` +
  `fresh CI runner than the same build without Warmbuild</span></p>` +
  race(bench) +
  `<table><tbody>` +
  row("Compile tasks from the cache", `${bench.hitRate}%`) +
  `</tbody></table>` +
  noteHtml(bench) +
  `</figure>`;

const tableRow = (bench: Benchmark) =>
  `<tr><td><a href="${escapeHtml(bench.repo)}" rel="noopener">${escapeHtml(bench.project)}</a> ` +
  `<a href="${escapeHtml(commitUrl(bench))}" rel="noopener"><code>${shortCommit(bench.commit)}` +
  `</code></a></td><td>${spreadText(bench.withoutS)}</td><td>${spreadText(bench.cachedS)}</td>` +
  `<td>${speedupText(bench.speedup)}</td><td>${bench.hitRate}%</td></tr>`;

/** The figures as one table, for the guides that tell how they were measured. */
export const benchmarksTableHtml = () =>
  `<div class="card"><div class="tbl-wrap"><table class="tbl">` +
  `<caption class="sr-only">Fresh-runner builds with and without Warmbuild</caption>` +
  `<thead><tr><th scope="col">App and commit</th><th scope="col">Without Warmbuild</th>` +
  `<th scope="col">Fresh runner, remote cache</th><th scope="col">Speedup</th>` +
  `<th scope="col">Compile tasks hit</th></tr></thead>` +
  `<tbody>${BENCHMARKS.map(tableRow).join("")}</tbody></table></div></div>`;

/** Rounds, dates and Xcode, for the sentences that quote the figures. */
export const benchmarksScope = () =>
  `medians of ${BENCH_METHOD.rounds} rounds, ${BENCH_METHOD.dates}, on GitHub-hosted runners ` +
  `with ${BENCH_METHOD.xcode}`;

/** What each round's three runners do. */
const METHOD_RUNNERS =
  "Each round, one fresh runner builds the commit without Warmbuild; another fills the cache; " +
  "a third, at another checkout path, builds the commit from the remote cache alone, with its " +
  "Swift packages restored by the Action. Every build starts once the runner has settled " +
  "after boot.";

const METHOD_SPEEDUP = "The speedup is the median of the rounds’ ratios.";

const METHOD_NETNEWSWIRE =
  "The bench also builds NetNewsWire, a short build in which a generated file changes every " +
  "time, so 58 of its compiles never hit and it gains far less; its runs are in the bench " +
  "repository too.";

const METHOD_STEPS = `${METHOD_RUNNERS} ${METHOD_SPEEDUP} ${METHOD_NETNEWSWIRE}`;

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const methodItem = (label: string, html: string) => `<li><b>${label}</b> ${html}</li>`;

/** The method as a list under a closed "How we measured", so the section reads as its figures. */
const methodHtml = () =>
  `<details class="bench-method"><summary>How we measured</summary><ul>` +
  methodItem(
    "Rounds.",
    `${BENCH_METHOD.rounds} rounds, ${BENCH_METHOD.dates}. The figures are medians. ` +
      METHOD_SPEEDUP,
  ) +
  methodItem("Runners.", METHOD_RUNNERS) +
  methodItem(
    "Build.",
    `${inlineCode(BENCH_METHOD.build)}; ${BENCH_METHOD.xcode}; ${BENCH_METHOD.runner}.`,
  ) +
  methodItem(
    "Hits.",
    "xcodebuild’s “Cache hit” and “Cache miss” lines, the cacheable Swift and Clang compile " +
      "tasks.",
  ) +
  methodItem(
    "Not cached.",
    `${capitalize(NOT_CACHED)}. On Wikipedia those are most of ` +
      "what is left.",
  ) +
  methodItem(
    "Spread.",
    "Hosted runners of one type can differ by a factor of two, so single rounds scatter widely.",
  ) +
  methodItem(
    "Best case.",
    "Nothing changed between the builds. A pull request that touches widely imported code " +
      "recompiles what depends on it.",
  ) +
  methodItem("NetNewsWire.", METHOD_NETNEWSWIRE) +
  `</ul><p><a href="${BENCH_REPO}" rel="noopener">The workflow and every run</a> are public; ` +
  `anyone can run it again.</p></details>`;

/** The one thing to take from the cards, before the method. */
const takeawayHtml = () =>
  `<p class="bench-takeaway">Every compile task hit, and the builds still took minutes: the ` +
  `cache serves compiling, not the rest of the build. Each figure is the median of ` +
  `${BENCH_METHOD.rounds} rounds.</p>`;

/** The landing page's section: nothing at all until a measured run is in the list. */
export const benchmarksHtml = () => {
  if (BENCHMARKS.length === 0) return "";
  return (
    `<section class="bench" id="benchmarks" aria-labelledby="bench-title"><div class="frame">` +
    `<h2 id="bench-title" class="bench-title">Measured on public apps</h2>` +
    `<p class="bench-lead">Two fresh CI runners per app: one without Warmbuild, one from the ` +
    `cache. Full builds where nothing changed, the best case for a cache.</p>` +
    `<div class="bench-grid">${BENCHMARKS.map(benchCard).join("")}</div>` +
    takeawayHtml() +
    methodHtml() +
    `</div></section>`
  );
};

const benchLine = (bench: Benchmark) =>
  `- ${bench.project} (${bench.repo}, commit ${shortCommit(bench.commit)}): without Warmbuild ` +
  `${spreadText(bench.withoutS)}; a fresh runner from the remote cache ` +
  `${spreadText(bench.cachedS)}; ${speedupText(bench.speedup)}; ${bench.hitRate}% of compile ` +
  `tasks hit (${bench.hits}).${bench.note ? ` ${bench.note}` : ""}`;

const methodText = () =>
  `${BENCH_METHOD.rounds} rounds, ${BENCH_METHOD.dates}; medians with the range of the rounds. ` +
  `${METHOD_STEPS} ${BENCH_METHOD.build}; ${BENCH_METHOD.xcode}; ${BENCH_METHOD.runner}. Full ` +
  `builds where nothing changed, the best case for a cache. The cache does not serve ` +
  `${NOT_CACHED}, so 100% hits is not a tenfold build. Workflow and runs: ${BENCH_REPO}`;

/** The same figures for llms-full.txt; empty while there are none. */
export const benchmarksText = () => {
  if (BENCHMARKS.length === 0) return "";
  const lines = BENCHMARKS.map(benchLine).join("\n");
  return `## Measured on public apps\n\n${lines}\n\n${methodText()}\n\n`;
};

/** One sentence for the FAQ and llms.txt. */
export const benchmarksSummary = () =>
  BENCHMARKS.map(
    (bench) =>
      `${bench.project}: ${bench.withoutS.median} s without Warmbuild, ${bench.cachedS.median} s ` +
      `on a fresh runner from the cache (${times(bench.speedup.median)})`,
  ).join("; ");

/** Under the hero's lead: the measured figures in one line, linked to the section. */
export const heroProofHtml = () => {
  if (BENCHMARKS.length === 0) return "";
  const figures = BENCHMARKS.map(
    (bench, index) =>
      `<b>${times(bench.speedup.median)}</b>${index === 0 ? " faster" : ""} on ` +
      escapeHtml(bench.project),
  ).join(", ");
  return (
    `<p class="hero-proof"><a href="#benchmarks">Fresh CI runners: ${figures}</a>` +
    `<span>measured against the same build without Warmbuild; every run is public</span></p>`
  );
};
