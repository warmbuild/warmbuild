import { BENCHMARKS } from "../benchmarks.ts";

const AXIS_MIN = 1;
const AXIS_MAX = 4;
const PERCENT = 100;

const axisPercent = (speedup: number) => ((speedup - AXIS_MIN) / (AXIS_MAX - AXIS_MIN)) * PERCENT;

/** The four apps' median speedups as dots on one axis, the range between the slowest and the
 * fastest drawn as a warm segment: what "1.9–3.5×" is made of. */
export const speedupBarHtml = () => {
  const medians = BENCHMARKS.map((bench) => bench.speedup.median);
  const from = axisPercent(Math.min(...medians));
  const to = axisPercent(Math.max(...medians));
  const dots = medians
    .map((median) => `<i class="kd" style="--at:${axisPercent(median).toFixed(1)}%"></i>`)
    .join("");
  return (
    `<span class="kr" aria-hidden="true">` +
    `<i class="kr-range" style="--from:${from.toFixed(1)}%;--to:${to.toFixed(1)}%"></i>${dots}` +
    `<em>${AXIS_MIN}×</em><em>${AXIS_MAX}×</em></span>`
  );
};
