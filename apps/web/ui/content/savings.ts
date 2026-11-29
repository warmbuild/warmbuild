// What Warmbuild would save a team on GitHub-hosted macOS runners: the landing page's calculator.
// The estimate is a plain function so the page renders it without script (with the defaults) and
// the script recomputes it as the inputs change. Every assumption is a measured or published
// figure, and the page names each one.
import { BENCHMARKS } from "./benchmarks.ts";
import { PRICING, RATES } from "./pricing.ts";

/** Working days in a month: CI mostly runs on weekdays. */
export const WORKDAYS_PER_MONTH = 21;

/**
 * Cache downloads of one full build from the remote cache: Wikipedia iOS on a fresh runner
 * downloaded 0.64 GB in the bench. A pull request that reuses DerivedData downloads less.
 */
export const GB_PER_BUILD = 0.64;

/** The lowest measured median, so the estimate never leans on the best app. */
/** Where the default runner price comes from, linked beside it. */
const RUNNER_PRICE_SOURCE = PRICING.runnerAnchor.source;

export const SPEEDUP = Math.min(...BENCHMARKS.map((bench) => bench.speedup.median));

export interface SavingsInput {
  /** Minutes the Xcode build step takes today. */
  readonly buildMinutes: number;
  /** CI jobs that run that build, per working day. */
  readonly jobsPerDay: number;
  /** What a runner minute costs, in dollars. */
  readonly perMinute: number;
}

export interface Savings {
  /** One build step today, and with the cache, in minutes. */
  readonly minutesBefore: number;
  readonly minutesAfter: number;
  readonly builds: number;
  /** How much sooner each build step finishes, in minutes: what a developer waits less. */
  readonly minutesPerBuild: number;
  readonly minutesSaved: number;
  readonly runnerDollarsSaved: number;
  readonly downloadGb: number;
  readonly cacheDollars: number;
  readonly netDollars: number;
}

export const DEFAULT_INPUT: SavingsInput = {
  buildMinutes: 12,
  jobsPerDay: 40,
  perMinute: RATES.runnerPerMinute,
};

/** Negative, missing or absurd values count as zero, so the page never shows NaN. */
const usable = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/** A month of builds: minutes and dollars saved, and the cache's own price for the downloads. */
export const estimateSavings = (input: SavingsInput): Savings => {
  const builds = usable(input.jobsPerDay) * WORKDAYS_PER_MONTH;
  const minutesPerBuild = usable(input.buildMinutes) * (1 - 1 / SPEEDUP);
  const minutesSaved = builds * minutesPerBuild;
  const runnerDollarsSaved = minutesSaved * usable(input.perMinute);
  const downloadGb = builds * GB_PER_BUILD;
  const billableGb = Math.max(0, downloadGb - RATES.freeDownloadGb);
  const cacheDollars = billableGb * RATES.perGb;
  return {
    minutesBefore: usable(input.buildMinutes),
    minutesAfter: usable(input.buildMinutes) - minutesPerBuild,
    builds,
    minutesPerBuild,
    minutesSaved,
    runnerDollarsSaved,
    downloadGb,
    cacheDollars,
    netDollars: runnerDollarsSaved - cacheDollars,
  };
};

const dollars = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;

const hours = (minutes: number) => `${Math.round(minutes / 60).toLocaleString("en-US")} h`;

/** The one line the calculator leads with: time and net money a month. */
const headline = (savings: Savings) => {
  const time = hours(savings.minutesSaved);
  if (savings.netDollars >= 0) return `${time} and ${dollars(savings.netDollars)} a month saved`;
  return `${time} a month saved, for ${dollars(-savings.netDollars)} more a month`;
};

/** The figures the page shows, by the `data-out` name of their element. */
/** The money line under the hours: net of the cache's own price, or what it costs on top. */
const netFigure = (savings: Savings) =>
  savings.netDollars >= 0 ? dollars(savings.netDollars) : `+${dollars(-savings.netDollars)}`;

const netLabel = (savings: Savings) =>
  savings.netDollars >= 0
    ? "runner cost saved a month, after Warmbuild"
    : "a month more than the runner minutes it saves";

const minutes = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)} min`;

export const savingsFigures = (savings: Savings): Readonly<Record<string, string>> => ({
  headline: headline(savings),
  hours: hours(savings.minutesSaved),
  builds: `of build time back a month, over ${savings.builds.toLocaleString("en-US")} builds`,
  net: netFigure(savings),
  netLabel: netLabel(savings),
  before: minutes(savings.minutesBefore),
  after: minutes(savings.minutesAfter),
  sooner: `${savings.minutesPerBuild.toFixed(1)} min`,
  runner: dollars(savings.runnerDollarsSaved),
  cache: savings.cacheDollars === 0 ? "$0 (free tier)" : dollars(savings.cacheDollars),
});

const field = (name: keyof SavingsInput, label: string, value: number, step: string) =>
  `<label class="calc-field"><span>${label}</span><input type="number" inputmode="decimal" ` +
  `min="0" step="${step}" name="${name}" value="${value}" /></label>`;

interface SliderSpec {
  readonly name: keyof SavingsInput;
  readonly label: string;
  readonly unit: string;
  readonly max: number;
}

/** A slider with its value printed large beside the label: the two inputs most visitors move. */
const slider = (spec: SliderSpec, value: number) =>
  `<label class="calc-slider"><span class="calc-slider-head"><span>${spec.label}</span>` +
  `<b><output data-echo="${spec.name}">${value}</output> ${spec.unit}</b></span>` +
  `<input type="range" min="1" max="${spec.max}" step="1" name="${spec.name}" value="${value}" />` +
  `</label>`;

/** Longest build and most builds a day the sliders reach: past these, few teams, and a slider
    this long stays precise to one step. */
const BUILD_MINUTES_MAX = 60;
const JOBS_PER_DAY_MAX = 200;

/** Squares in a build row: one build step today, drawn as compile tasks. */
export const BUILD_SQUARES = 24;

const squares = (lit: number) =>
  Array.from({ length: BUILD_SQUARES }, (_, index) =>
    index < lit ? "<i data-on></i>" : "<i></i>",
  ).join("");

/** A build step as a row of squares: lit for the time it still takes, out for the rest. */
const buildRow = (label: string, out: string, value: string, lit: number, warm: boolean) =>
  `<div class="calc-build"${warm ? " data-warm" : ""}><span>${label}</span>` +
  `<span class="calc-squares" aria-hidden="true">${squares(lit)}</span>` +
  `<b data-out="${out}">${value}</b></div>`;

const figure = (name: string, label: string, value: string) =>
  `<div><dt>${label}</dt><dd data-out="${name}">${value}</dd></div>`;

/** The runner price as one line that opens to edit: most visitors keep GitHub's price. */
const rateField = () =>
  `<details class="calc-rate"><summary>At <a href="${RUNNER_PRICE_SOURCE}" rel="noopener">` +
  `GitHub’s macOS price</a>, $${DEFAULT_INPUT.perMinute} a minute. <span>Edit</span></summary>` +
  field("perMinute", "Runner, $ a minute", DEFAULT_INPUT.perMinute, "0.001") +
  `</details>`;

/** Everything behind the headline, closed: the parts of the sum and what it assumes. */
const howHtml = (shown: Readonly<Record<string, string>>) =>
  `<details class="calc-how"><summary>How we calculate</summary>` +
  `<dl>` +
  figure("sooner", "Each build finishes sooner by", shown.sooner ?? "") +
  figure("runner", "Runner cost saved", shown.runner ?? "") +
  figure("cache", "Warmbuild for those downloads", shown.cache ?? "") +
  `</dl>` +
  `<p>The build step gets ${SPEEDUP.toFixed(1)}× faster, the lowest of the ` +
  `<a href="#benchmarks">measured speedups</a>; ${WORKDAYS_PER_MONTH} working days; ` +
  `${GB_PER_BUILD} GB downloaded per build, what a full Wikipedia iOS build fetched from the ` +
  `cache. Other steps of the job (checkout, tests, upload) are left out, and the time ` +
  `developers no longer wait is not priced.</p>` +
  `</details>`;

/** The calculator with the defaults filled in; landing/savings.ts makes it live. */
export const savingsHtml = () => {
  const shown = savingsFigures(estimateSavings(DEFAULT_INPUT));
  const warmSquares = Math.round(BUILD_SQUARES / SPEEDUP);
  return (
    `<form class="calc" data-calc aria-labelledby="calc-title">` +
    `<div class="calc-in">` +
    `<h3 id="calc-title" class="calc-title">What it would save you</h3>` +
    slider(
      { name: "buildMinutes", label: "Xcode build step", unit: "min", max: BUILD_MINUTES_MAX },
      DEFAULT_INPUT.buildMinutes,
    ) +
    slider(
      { name: "jobsPerDay", label: "CI builds a working day", unit: "", max: JOBS_PER_DAY_MAX },
      DEFAULT_INPUT.jobsPerDay,
    ) +
    rateField() +
    `</div>` +
    `<div class="calc-out">` +
    `<p class="sr-only" data-out="headline" aria-live="polite">${shown.headline}</p>` +
    `<p class="calc-big"><b data-out="hours">${shown.hours}</b>` +
    `<span data-out="builds">${shown.builds}</span></p>` +
    `<p class="calc-net"><b data-out="net">${shown.net}</b>` +
    `<span data-out="netLabel">${shown.netLabel}</span></p>` +
    `<div class="calc-builds">` +
    buildRow("One build today", "before", shown.before ?? "", BUILD_SQUARES, false) +
    buildRow("With Warmbuild", "after", shown.after ?? "", warmSquares, true) +
    `</div>` +
    howHtml(shown) +
    `</div>` +
    `</form>`
  );
};
