import type { Checkup } from "@warmbuild/api/checkup/checkup";
import {
  BENCH_REPO,
  BENCHMARKS,
  roundsText,
  TEST_COMPILE_RUN,
  TEST_COMPILE_SHARES,
  TEST_STEP_WARM,
} from "@warmbuild/content/benchmarks";
import { count, escapeHtml, percent, times } from "./figures.ts";

type Report = NonNullable<Checkup>;

const roundsOf = (project: string) => {
  const bench = BENCHMARKS.find((candidate) => candidate.project === project);
  return bench ? `${roundsText(bench)}, ` : "";
};

const benchmarkFigures = (report: Report) =>
  report.warmbuild.benchmarks
    .map(
      (benchmark) =>
        `${times(benchmark.median)} on ${escapeHtml(benchmark.project)} ` +
        `(${roundsOf(benchmark.project)}rounds ${times(benchmark.min)}–${times(benchmark.max)})`,
    )
    .join("; ");

const buildEstimate = (report: Report) => {
  const { buildMinutesPerWeek, buildSavedMinutesPerWeek } = report.warmbuild;
  if (buildMinutesPerWeek === 0 || buildSavedMinutesPerWeek === undefined) {
    return "<p>No build steps were found in these runs, so no measured figure applies.</p>";
  }
  const { low, high } = buildSavedMinutesPerWeek;
  const saved = `${count(low)}–${count(high)} min less`;
  return (
    `<p><b>Build steps: ${count(buildMinutesPerWeek)} min a week, ${saved}</b> if your builds ` +
    `behave like the public benchmarks.</p>`
  );
};

const buildEvidence = (report: Report) =>
  report.warmbuild.buildSavedMinutesPerWeek === undefined
    ? ""
    : `<p>On the public benchmarks, a fresh runner building from the cache was faster by ` +
      `${benchmarkFigures(report)}. Those were ` +
      `full builds where nothing changed, the best case for a cache; ` +
      `<a href="${BENCH_REPO}" rel="noopener">every run is public</a>.</p>`;

const testEstimate = (report: Report) => {
  const minutes = report.warmbuild.testMinutesPerWeek;
  if (minutes === 0) return "";
  return (
    `<p><b>Test steps: ${count(minutes)} min a week.</b> They compile the test targets too; ` +
    `how much of yours is compiling is unknown until the Action’s CI report runs.</p>`
  );
};

const evidence = (report: Report) =>
  `<details class="checkup-evidence"><summary>What these figures rest on</summary>` +
  buildEvidence(report) +
  (report.warmbuild.testMinutesPerWeek === 0 ? "" : `<p>${testCompileSeen()}</p>`) +
  `</details>`;

const compileShare = (seen: (typeof TEST_COMPILE_SHARES)[number]) =>
  `${seen.project} ${seen.compileSec} s of ${seen.testStepSec} s ` +
  `(${percent(seen.compileSec / seen.testStepSec)}${"approximate" in seen ? ", approximate" : ""})`;

const testCompileSeen = () => {
  const warm = TEST_STEP_WARM;
  return (
    `What we have seen: compiling took ${TEST_COMPILE_SHARES.map(compileShare).join(" and ")} ` +
    `of a test step on one GitHub runner, and with Warmbuild warm ${warm.project}’s whole test ` +
    `step took ${warm.warmSec} s instead of ${warm.coldSec} s ` +
    `(<a href="${TEST_COMPILE_RUN}" rel="noopener">the run</a>).`
  );
};

export const warmbuildHtml = (report: Report) =>
  `<div class="aside"><p class="label">What Warmbuild would change</p>` +
  buildEstimate(report) +
  testEstimate(report) +
  evidence(report) +
  `<p><a href="#next">Add the Action</a> or <a href="${BENCH_REPO}" rel="noopener">measure it ` +
  `on your repository</a>.</p></div>`;
