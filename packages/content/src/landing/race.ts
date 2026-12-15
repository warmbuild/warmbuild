import { BENCH_METHODS, BENCHMARKS, type Benchmark } from "../benchmarks.ts";

const RACE_PROJECT = "IceCubes";

export const RACE_SQUARES = 96;

export const RACE_TASKS_END = { cold: 0.86, warm: 0.3 } as const;

export type RaceRun = keyof typeof RACE_TASKS_END;

interface LogLine {
  readonly at: number;
  readonly step: string;
  readonly target: string;
  readonly tag?: string;
}

const COLD_LOG: ReadonlyArray<LogLine> = [
  { at: 0.02, step: "ResolvePackages", target: "IceCubes.xcodeproj" },
  { at: 0.08, step: "CompileSwift", target: "TimelineView.swift", tag: "compiling" },
  { at: 0.24, step: "CompileSwift", target: "StatusRowView.swift", tag: "compiling" },
  { at: 0.42, step: "CompileSwift", target: "AccountDetailView.swift", tag: "compiling" },
  { at: 0.6, step: "CompileSwift", target: "NotificationsListView.swift", tag: "compiling" },
  { at: 0.78, step: "CompileSwift", target: "ExploreView.swift", tag: "compiling" },
  { at: 0.88, step: "CompileAssetCatalog", target: "Assets.xcassets" },
  { at: 0.95, step: "Ld", target: "IceCubes.app" },
];

const WARM_LOG: ReadonlyArray<LogLine> = [
  { at: 0.02, step: "ResolvePackages", target: "IceCubes.xcodeproj" },
  { at: 0.12, step: "CompileSwift", target: "TimelineView.swift", tag: "from cache" },
  { at: 0.16, step: "CompileSwift", target: "StatusRowView.swift", tag: "from cache" },
  { at: 0.2, step: "CompileSwift", target: "AccountDetailView.swift", tag: "from cache" },
  { at: 0.24, step: "CompileSwift", target: "NotificationsListView.swift", tag: "from cache" },
  { at: 0.28, step: "CompileSwift", target: "ExploreView.swift", tag: "from cache" },
  { at: 0.55, step: "CompileAssetCatalog", target: "Assets.xcassets" },
  { at: 0.9, step: "Ld", target: "IceCubes.app" },
];

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const clockText = (seconds: number) => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

export const raceBench = (): Benchmark => {
  const bench = BENCHMARKS.find((entry) => entry.project === RACE_PROJECT);
  if (!bench) throw new Error(`The race needs the ${RACE_PROJECT} benchmark`);
  return bench;
};

const logLineHtml = (line: LogLine) =>
  `<li data-at="${line.at}"><span class="t-d">${line.step}</span>` +
  `<span>${escapeHtml(line.target)}</span>` +
  (line.tag ? `<em>${line.tag}</em>` : "") +
  `</li>`;

const squaresHtml = () => `<i></i>`.repeat(RACE_SQUARES);

interface WindowFacts {
  readonly run: RaceRun;
  readonly title: string;
  readonly seconds: number;
  readonly log: ReadonlyArray<LogLine>;
  readonly result: string;
}

const windowHtml = (facts: WindowFacts) =>
  `<div class="tw" data-run="${facts.run}" data-seconds="${facts.seconds}">` +
  `<div class="tw-top"><i></i><i></i><i></i><span>${facts.title}</span>` +
  `<b class="tw-progress" aria-hidden="true"></b></div>` +
  `<div class="tw-body">` +
  `<p class="tw-cmd"><span class="t-c">$</span> xcodebuild -scheme IceCubes build` +
  `<i class="tw-cursor" aria-hidden="true"></i></p>` +
  `<div class="tw-tasks" aria-hidden="true">${squaresHtml()}</div>` +
  `<ol class="tw-log">${facts.log.map(logLineHtml).join("")}</ol>` +
  `<div class="tw-end"><div class="tw-status">` +
  `<p class="tw-ok">** BUILD SUCCEEDED **</p>` +
  `<p class="tw-building" aria-hidden="true">Building<i></i></p>` +
  `<p class="tw-result">${facts.result}</p></div>` +
  `<b class="tw-clock" data-clock>${clockText(facts.seconds)}</b></div>` +
  `</div></div>`;

const SECONDS_PER_MINUTE = 60;
const RANGE_AXIS_SECONDS = 720;
const RANGE_CELLS = 48;
const RANGE_TICKS = [0, 3, 6, 9, 12];

interface Spread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

const cellOf = (seconds: number) =>
  Math.min(RANGE_CELLS - 1, Math.floor((seconds / RANGE_AXIS_SECONDS) * RANGE_CELLS));

const rangeCellHtml = (index: number, spread: Spread) => {
  const inside = index >= cellOf(spread.min) && index <= cellOf(spread.max);
  if (index === cellOf(spread.median)) return `<i data-median style="--i:${index}"></i>`;
  return inside ? `<i data-in style="--i:${index}"></i>` : `<i></i>`;
};

const rangeRowHtml = (run: RaceRun, label: string, spread: Spread) =>
  `<div class="rr-row" data-run="${run}"><p class="rr-head"><span>${label}</span>` +
  `<span class="rr-text"><b>${clockText(spread.median)}</b> median · ` +
  `${clockText(spread.min)} to ${clockText(spread.max)}</span></p>` +
  `<div class="rr-track" aria-hidden="true">` +
  Array.from({ length: RANGE_CELLS }, (_, index) => rangeCellHtml(index, spread)).join("") +
  `</div></div>`;

const rangeTickHtml = (minutes: number) => {
  const at = (minutes * SECONDS_PER_MINUTE) / RANGE_AXIS_SECONDS;
  const label = minutes === 0 ? "0" : `${minutes} min`;
  return `<span style="--at:${at}">${label}</span>`;
};

const rangeAxisHtml = () =>
  `<div class="rr-axis" aria-hidden="true">` +
  RANGE_TICKS.map((minutes) => rangeTickHtml(minutes)).join("") +
  `</div>`;

/** What the two clocks stand for: every round of the benchmark on one time axis, one square per
 * 15 seconds, the median lit and the spread dimmer, beside the median speedup and its range. */
const rangeHtml = () => {
  const bench = raceBench();
  const rounds = BENCH_METHODS[bench.method].rounds;
  return (
    `<div class="race-range" data-range>` +
    `<div class="rr-rows">` +
    rangeRowHtml("cold", "Without", bench.withoutS) +
    rangeRowHtml("warm", "With", bench.cachedS) +
    rangeAxisHtml() +
    `</div><p class="rr-verdict"><b>${bench.speedup.median.toFixed(1)}×</b>faster, median of ${rounds} rounds` +
    `<span>${bench.speedup.min.toFixed(1)}× to ${bench.speedup.max.toFixed(1)}× across the rounds` +
    `</span></p></div>`
  );
};

export const raceHtml = () => {
  const bench = raceBench();
  const speedup = `${bench.speedup.median.toFixed(1)}×`;
  return (
    windowHtml({
      run: "cold",
      title: "Fresh runner · without Warmbuild",
      seconds: bench.withoutS.median,
      log: COLD_LOG,
      result: "Compiled every file again",
    }) +
    windowHtml({
      run: "warm",
      title: "Fresh runner · with Warmbuild",
      seconds: bench.cachedS.median,
      log: WARM_LOG,
      result: `Downloaded what was compiled · <b>${speedup} faster</b>`,
    }) +
    rangeHtml()
  );
};

export const raceNote = () => {
  const bench = raceBench();
  const method = BENCH_METHODS[bench.method];
  return (
    `${RACE_PROJECT}, the same commit on two fresh GitHub runners. The clocks are the ` +
    `${method.statistic}s of ${method.rounds} rounds; the log is an illustration.`
  );
};
