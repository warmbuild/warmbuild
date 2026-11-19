// Measured builds of public apps, from the public repository github.com/warmbuild/bench: a cold
// build on one fresh runner against a second fresh runner served only by the remote cache. The
// landing page's section, the FAQ and the agent files are rendered from this list; it is left
// out while the list is empty, so nothing is published before a run backs it. Every figure here
// is a median over the rounds, with its range: add a project only with its runs.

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
  /** Wall time of `xcodebuild build` on a fresh runner with nothing cached, in seconds. */
  readonly coldS: Spread;
  /** The same build on another fresh runner, at another checkout path, from the remote cache. */
  readonly warmS: Spread;
  /** The median of the rounds' cold ÷ warm, as the bench reports it. */
  readonly speedup: number;
  /** Hits among xcodebuild's "Cache hit" / "Cache miss" lines on the fresh runner, in percent. */
  readonly hitRate: number;
  /** The counts behind the hit rate, as the bench reports them. */
  readonly hits: string;
  /**
   * The same build again on the runner that built it cold, DerivedData wiped, served from the
   * runner's own disk: what the cache gives without the network.
   */
  readonly sameRunner: { readonly warmS: number; readonly speedup: number };
}

export const BENCH_REPO = "https://github.com/warmbuild/bench";

/** One method for every project (the bench repository's bench.yml). */
export const BENCH_METHOD = {
  rounds: 6,
  dates: "18–19 November 2026",
  xcode: "Xcode 27.2",
  runner: "GitHub-hosted macOS arm64 runners, standard size",
  build: "`xcodebuild build`, Debug, iOS Simulator, generic destination, code signing off",
} as const;

/** Build work the compilation cache does not serve: why every hit is not a tenfold build. */
const NOT_CACHED =
  "package resolution, asset catalogs, storyboards, script phases, dependency scanning and linking";

export const BENCHMARKS: ReadonlyArray<Benchmark> = [
  {
    project: "Wikipedia iOS",
    repo: "https://github.com/wikimedia/wikipedia-ios",
    commit: "7fda4f243532999f4919a6c79b6571ce5d4f7fa5",
    coldS: { median: 578, min: 457, max: 683 },
    warmS: { median: 388, min: 214, max: 454 },
    speedup: 1.5,
    hitRate: 100,
    hits: "1938 of 1938",
    sameRunner: { warmS: 228, speedup: 2.5 },
  },
  {
    project: "IceCubes",
    repo: "https://github.com/Dimillian/IceCubesApp",
    commit: "98098b9c4b5928f89f338203193c2bf40ab7f38c",
    coldS: { median: 647, min: 550, max: 759 },
    warmS: { median: 317, min: 281, max: 370 },
    speedup: 2,
    hitRate: 100,
    hits: "2609 of 2609 in the last round; the count moves by a few between rounds",
    sameRunner: { warmS: 254, speedup: 2.5 },
  },
];

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** `code` spans in the method text, as on the rest of the page. */
const inlineCode = (text: string) => escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");

const times = (speedup: number) => `${speedup.toFixed(1)}×`;

const spreadText = (spread: Spread) => `${spread.median} s (${spread.min}–${spread.max})`;

const shortCommit = (commit: string) => commit.slice(0, 7);

const commitUrl = (bench: Benchmark) => `${bench.repo}/commit/${bench.commit}`;

const row = (label: string, value: string) =>
  `<tr><th scope="row">${label}</th><td>${value}</td></tr>`;

const benchCard = (bench: Benchmark) =>
  `<figure class="bench-card"><figcaption><a href="${escapeHtml(bench.repo)}" rel="noopener">` +
  `${escapeHtml(bench.project)}</a><a class="bench-commit" href="${escapeHtml(commitUrl(bench))}" ` +
  `rel="noopener">${shortCommit(bench.commit)}</a></figcaption>` +
  `<p class="bench-fig"><b>${times(bench.speedup)}</b><span>fresh runner from the cache, ` +
  `against a cold build</span></p>` +
  `<table><tbody>` +
  row("Cold build", spreadText(bench.coldS)) +
  row("Fresh runner, remote cache", spreadText(bench.warmS)) +
  row("Compile tasks from the cache", `${bench.hitRate}%`) +
  row(
    "Same runner, DerivedData wiped",
    `${bench.sameRunner.warmS} s · ${times(bench.sameRunner.speedup)}`,
  ) +
  `</tbody></table><p class="bench-note">Hits: ${escapeHtml(bench.hits)}.</p></figure>`;

const methodHtml = () =>
  `<p class="bench-method">${BENCH_METHOD.rounds} rounds, ${BENCH_METHOD.dates}; medians, with the ` +
  `range of the rounds in brackets. Each round builds the commit cold on one runner, then on a ` +
  `fresh runner at another checkout path from the remote cache alone. ${inlineCode(BENCH_METHOD.build)}; ` +
  `${BENCH_METHOD.xcode}; ${BENCH_METHOD.runner}. Hits count xcodebuild’s “Cache hit” and ` +
  `“Cache miss” lines, the cacheable Swift and Clang compile tasks. ` +
  `<a href="${BENCH_REPO}" rel="noopener">The workflow and every run</a> are public; anyone can run ` +
  `it again.</p>`;

/** The landing page's section: nothing at all until a measured run is in the list. */
export const benchmarksHtml = () => {
  if (BENCHMARKS.length === 0) return "";
  return (
    `<section class="bench" id="benchmarks" aria-labelledby="bench-title"><div class="frame">` +
    `<h2 id="bench-title" class="bench-title">Measured on public apps</h2>` +
    `<p class="bench-lead">A CI job starts on a fresh runner. Here, one fresh runner built each app ` +
    `cold and a second one built the same commit from the cache the first had filled. These are ` +
    `full builds where nothing changed: the best case for a cache. A pull request that touches ` +
    `widely imported code recompiles what depends on it.</p>` +
    `<div class="bench-grid">${BENCHMARKS.map(benchCard).join("")}</div>` +
    `<p class="bench-caveat">Every compile task hit, and the builds still took minutes: the cache ` +
    `serves compiling, not ${NOT_CACHED}. On Wikipedia those are most of what is left. The two ` +
    `builds of a round ran on different runners of the same type, and hosted runners differ a lot: ` +
    `the cold Wikipedia build alone took between 457 and 683 s.</p>` +
    methodHtml() +
    `</div></section>`
  );
};

const benchLine = (bench: Benchmark) =>
  `- ${bench.project} (${bench.repo}, commit ${shortCommit(bench.commit)}): cold build ` +
  `${spreadText(bench.coldS)}; fresh runner from the remote cache ${spreadText(bench.warmS)}; ` +
  `${times(bench.speedup)}; ${bench.hitRate}% of compile tasks hit (${bench.hits}). Same runner ` +
  `with DerivedData wiped: ${bench.sameRunner.warmS} s, ${times(bench.sameRunner.speedup)}.`;

const methodText = () =>
  `${BENCH_METHOD.rounds} rounds, ${BENCH_METHOD.dates}; medians with the range of the rounds. ` +
  `A cold build on one fresh runner, then a fresh runner at another checkout path building the ` +
  `same commit from the remote cache alone; the two are different runners of the same type, and ` +
  `hosted runners vary a lot. ${BENCH_METHOD.build}; ${BENCH_METHOD.xcode}; ${BENCH_METHOD.runner}. ` +
  `Full builds where nothing changed, the best case for a cache. The cache does not serve ` +
  `${NOT_CACHED}, so 100% hits is not a tenfold build. Workflow and runs: ${BENCH_REPO}`;

/** The same figures for llms-full.txt; empty while there are none. */
export const benchmarksText = () => {
  if (BENCHMARKS.length === 0) return "";
  return `## Measured on public apps\n\n${BENCHMARKS.map(benchLine).join("\n")}\n\n${methodText()}\n\n`;
};

/** One sentence for the FAQ and llms.txt. */
export const benchmarksSummary = () =>
  BENCHMARKS.map(
    (bench) =>
      `${bench.project}: ${bench.coldS.median} s cold, ${bench.warmS.median} s on a fresh runner ` +
      `from the cache (${times(bench.speedup)})`,
  ).join("; ");
