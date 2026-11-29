// The benchmarks as one scoreboard: a row per app, its two builds as bars on one time axis and
// the speedup large. The figures come from BENCHMARKS, the same data as the guides and llms.txt.
import { BENCH_METHODS, BENCH_REPO, BENCHMARKS, type Benchmark } from "./benchmarks.ts";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const clock = (seconds: number) => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** "iOS · median of 9 rounds" or "macOS · average of 2 rounds". */
const methodLine = (bench: Benchmark) => {
  const method = BENCH_METHODS[bench.method];
  const platform = method.platform.split(" ")[0] ?? method.platform;
  return `${platform} · ${method.statistic} of ${method.rounds} rounds`;
};

const rowHtml = (bench: Benchmark, slowestS: number) =>
  `<li class="sb-row" style="--cold: ${(bench.withoutS.median / slowestS).toFixed(4)}; ` +
  `--warm: ${(bench.cachedS.median / slowestS).toFixed(4)}">` +
  `<div class="sb-app"><a href="${escapeHtml(bench.repo)}">${escapeHtml(bench.project)}</a>` +
  `<span>${methodLine(bench)}</span></div>` +
  `<div class="sb-bars">` +
  `<div class="sb-bar" data-run="cold"><i></i><span>${clock(bench.withoutS.median)}</span></div>` +
  `<div class="sb-bar" data-run="warm"><i></i><span>${clock(bench.cachedS.median)}</span></div>` +
  `</div><b class="sb-x">${bench.speedup.median.toFixed(1)}×</b></li>`;

export const scoreboardHtml = () => {
  const slowest = Math.max(...BENCHMARKS.map((bench) => bench.withoutS.median));
  return (
    `<div class="sb" data-scoreboard>` +
    `<div class="sb-legend"><span data-run="cold">Without Warmbuild</span>` +
    `<span data-run="warm">With Warmbuild, on a fresh runner</span></div>` +
    `<ol class="sb-rows">${BENCHMARKS.map((bench) => rowHtml(bench, slowest)).join("")}</ol>` +
    `</div>` +
    `<p class="sb-note">Full builds where nothing changed, the best case for a cache. Every ` +
    `compile task hit, and the builds still took minutes: the cache serves compiling, not ` +
    `packages, asset catalogs or linking. iOS apps ran on two runners, ` +
    `${BENCH_METHODS["two-runners"].rounds} rounds each; macOS apps on one runner, ` +
    `${BENCH_METHODS["same-runner"].rounds} rounds, which favours the build without Warmbuild. ` +
    `<a href="${BENCH_REPO}">Method, commits and runs →</a></p>`
  );
};
