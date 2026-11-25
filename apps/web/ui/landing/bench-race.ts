// Replays each benchmark card's race when it comes into view. Both builds start together and
// their bars grow at the same pace in build seconds, so the build with Warmbuild finishes first;
// then the speedup counts up to its measured value. The markup is the finished race, which is
// what shows without script or with reduced motion. Only transforms and text of fixed width move.
import { countUp, pinWidth } from "./count-up.ts";
import { onFirstView } from "./motion.ts";

/** The slower build's bar takes this long: long enough to read as a race, short enough to wait. */
const RACE_MS = 1800;
/** The speedup counts quickly once the race is over: the bars already made the point. */
const SPEEDUP_MS = 700;
/** Most of the card in view, so the race is seen from its start. */
const VIEW_THRESHOLD = 0.6;

interface Lane {
  readonly bar: HTMLElement;
  readonly time: HTMLElement;
  readonly seconds: number;
  readonly finished: string;
  /** The bar's finished length, as a share of the slower build's. */
  readonly share: number;
}

const laneOf = (row: Element): ReadonlyArray<Lane> => {
  const bar = row.querySelector<HTMLElement>(".race-track i");
  const time = row.querySelector<HTMLElement>("[data-seconds]");
  if (!bar || !time) return [];
  const share = Number(bar.style.getPropertyValue("--w"));
  const finished = time.textContent ?? "";
  return [{ bar, time, seconds: Number(time.dataset.seconds), finished, share }];
};

const lanesOf = (race: Element) => [...race.querySelectorAll(".race-row")].flatMap(laneOf);

const seconds = (value: number) => `${Math.round(value)} s`;

const speedupText = (value: number) => `${value.toFixed(1)}×`;

interface Speedup {
  readonly element: HTMLElement;
  readonly value: number;
  readonly finished: string;
}

const speedupOf = (card: Element): Speedup | undefined => {
  const element = card.querySelector<HTMLElement>("[data-speedup]");
  if (!element) return undefined;
  const finished = element.textContent ?? "";
  return { element, value: Number.parseFloat(finished), finished };
};

/** One bar's run: linear, since the bar is a clock and the race compares durations. */
const runLane = (lane: Lane) => {
  const grow = lane.bar.animate(
    [{ transform: "scaleX(0)" }, { transform: `scaleX(${lane.share})` }],
    { duration: RACE_MS * lane.share, easing: "linear" },
  );
  const timer = countUp(lane.time, {
    from: 0,
    to: lane.seconds,
    durationMs: RACE_MS * lane.share,
    format: seconds,
    finished: lane.finished,
  });
  return Promise.all([grow.finished, timer]);
};

const runRace = async (race: HTMLElement, lanes: ReadonlyArray<Lane>, speedup?: Speedup) => {
  race.dataset.race = "running";
  await Promise.all(lanes.map(runLane));
  race.dataset.race = "done";
  if (!speedup) return;
  await countUp(speedup.element, {
    from: 1,
    to: speedup.value,
    durationMs: SPEEDUP_MS,
    format: speedupText,
    finished: speedup.finished,
  });
};

/** The start line: widths pinned to the finished figures, then zeroed bars, times and speedup. */
const setToStart = (race: HTMLElement, lanes: ReadonlyArray<Lane>, speedup?: Speedup) => {
  for (const lane of lanes) pinWidth(lane.time);
  if (speedup) pinWidth(speedup.element);
  race.dataset.race = "ready";
  for (const lane of lanes) lane.time.textContent = seconds(0);
  if (speedup) speedup.element.textContent = speedupText(1);
};

/** Sets a card to the race's start, then runs it the first time the card is seen. */
const bindCard = (card: HTMLElement) => {
  const race = card.querySelector<HTMLElement>("[data-race]");
  if (!race) return;
  const lanes = lanesOf(race);
  const speedup = speedupOf(card);
  setToStart(race, lanes, speedup);
  onFirstView(card, () => void runRace(race, lanes, speedup), VIEW_THRESHOLD);
};

export const playBenchRaces = () => {
  for (const card of document.querySelectorAll<HTMLElement>(".bench-card")) bindCard(card);
};
