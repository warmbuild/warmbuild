// Measured builds of public apps, from the public repository github.com/warmbuild/bench: a cold
// build on a fresh runner against a fresh runner served by the remote cache. The landing page's
// section and the lines in llms-full.txt are rendered from this list and are left out while it
// is empty, so nothing is published before a run backs it. Add a project only with its run.

export interface Benchmark {
  /** The app, as its own repository names it ("NetNewsWire"). */
  readonly project: string;
  readonly repo: string;
  /** The commit that was built, so anyone can build the same thing. */
  readonly commit: string;
  readonly xcode: string;
  /** The runner as the bench repository's repos.json labels it (GitHub-hosted macOS arm64, standard). */
  readonly runner: string;
  /** Wall time of the build step on a fresh runner with no cache. */
  readonly coldS: number;
  /** The same build on another fresh runner, served by the remote cache the first one filled. */
  readonly warmS: number;
  /**
   * Hits among the "Cache hit" / "Cache miss" lines xcodebuild prints, in percent: cacheable
   * compile tasks (Swift and Clang), not every build task.
   */
  readonly hitRate: number;
  /** How it was measured, in one line. */
  readonly method: string;
}

export const BENCH_REPO = "https://github.com/warmbuild/bench";

export const BENCHMARKS: ReadonlyArray<Benchmark> = [];

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Cold ÷ warm, one decimal: more would claim precision one run does not have. */
const speedup = (bench: Benchmark) => `${(bench.coldS / bench.warmS).toFixed(1)}×`;

const shortCommit = (commit: string) => commit.slice(0, 7);

const row = (label: string, value: string) =>
  `<tr><th scope="row">${label}</th><td>${value}</td></tr>`;

const benchTable = (bench: Benchmark) =>
  `<figure class="bench-card"><figcaption><a href="${escapeHtml(bench.repo)}" rel="noopener">` +
  `${escapeHtml(bench.project)}</a><span>${escapeHtml(shortCommit(bench.commit))}</span></figcaption>` +
  `<table><tbody>` +
  row("Fresh runner, no cache", `${bench.coldS} s`) +
  row("Fresh runner, remote cache", `${bench.warmS} s`) +
  row("Faster", speedup(bench)) +
  row("Compile tasks from the cache", `${bench.hitRate}%`) +
  row("Xcode", escapeHtml(bench.xcode)) +
  row("Runner", escapeHtml(bench.runner)) +
  `</tbody></table><p class="bench-method">${escapeHtml(bench.method)}</p></figure>`;

/** The landing page's section: nothing at all until a measured run is in the list. */
export const benchmarksHtml = () => {
  if (BENCHMARKS.length === 0) return "";
  return (
    `<section class="bench" id="benchmarks" aria-labelledby="bench-title"><div class="frame">` +
    `<h2 id="bench-title" class="bench-title">Measured on public apps</h2>` +
    `<p class="bench-lead">Each app built twice on fresh GitHub-hosted runners: once with no cache, ` +
    `once served by the cache the first build filled. The two builds ran on different runners of ` +
    `the same type, and hosted runners vary from run to run. Hits count the cacheable compile ` +
    `tasks xcodebuild reports (Swift and Clang), not every build task. The scripts and results are in ` +
    `<a href="${BENCH_REPO}" rel="noopener">warmbuild/bench</a>, so you can run them yourself.</p>` +
    `<div class="bench-grid">${BENCHMARKS.map(benchTable).join("")}</div></div></section>`
  );
};

const benchLine = (bench: Benchmark) =>
  `- ${bench.project} (${bench.repo}, commit ${shortCommit(bench.commit)}, Xcode ${bench.xcode}, ` +
  `${bench.runner}): ${bench.coldS} s on a fresh runner with no cache, ${bench.warmS} s on a fresh ` +
  `runner served by the remote cache (${speedup(bench)}; different runners of the same type), ` +
  `${bench.hitRate}% of cacheable compile tasks hit. ${bench.method}`;

/** The same figures for llms-full.txt; empty while there are none. */
export const benchmarksText = () => {
  if (BENCHMARKS.length === 0) return "";
  return `## Measured on public apps\n\nScripts and results: ${BENCH_REPO}\n\n${BENCHMARKS.map(benchLine).join("\n")}\n\n`;
};
