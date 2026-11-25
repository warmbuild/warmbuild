// Replays each benchmark card's race when it comes into view. Both builds start together and
// their bars grow at the same pace in build seconds, so the build with Warmbuild finishes first;
// then the speedup gets a short pulse. The speedup itself never changes: it shows the measured
// value from the first paint, since any value on the way to it (1×, say) would read as a result.
// The markup is the finished race, which is what shows without script or with reduced motion.
// Only transforms and text of fixed width move.
import { countUp, pinWidth } from "./count-up.ts";
import { onFirstView } from "./motion.ts";

/** The slower build's bar takes this long: long enough to read as a race, short enough to wait. */
const RACE_MS = 1800;
/** A short pulse on the speedup once the race is over: the bars already made the point. */
const PULSE_MS = 500;
/** Enough growth to catch the eye, little enough not to crowd the line under it. */
const PULSE_SCALE = 1.06;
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

const speedupOf = (card: Element) => card.querySelector<HTMLElement>("[data-speedup]") ?? undefined;

/** Draws the eye to the speedup without changing what it says. */
const pulse = (speedup: HTMLElement) =>
  speedup.animate(
    [{ transform: "scale(1)" }, { transform: `scale(${PULSE_SCALE})` }, { transform: "scale(1)" }],
    { duration: PULSE_MS, easing: "ease-in-out" },
  ).finished;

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

const runRace = async (race: HTMLElement, lanes: ReadonlyArray<Lane>, speedup?: HTMLElement) => {
  race.dataset.race = "running";
  await Promise.all(lanes.map(runLane));
  race.dataset.race = "done";
  if (speedup) await pulse(speedup);
};

/** The start line: the times' widths pinned to the finished figures, then zeroed bars and times. */
const setToStart = (race: HTMLElement, lanes: ReadonlyArray<Lane>) => {
  for (const lane of lanes) pinWidth(lane.time);
  race.dataset.race = "ready";
  for (const lane of lanes) lane.time.textContent = seconds(0);
};

/** Sets a card to the race's start, then runs it the first time the card is seen. */
const bindCard = (card: HTMLElement) => {
  const race = card.querySelector<HTMLElement>("[data-race]");
  if (!race) return;
  const lanes = lanesOf(race);
  const speedup = speedupOf(card);
  setToStart(race, lanes);
  onFirstView(card, () => void runRace(race, lanes, speedup), VIEW_THRESHOLD);
};

export const playBenchRaces = () => {
  for (const card of document.querySelectorAll<HTMLElement>(".bench-card")) bindCard(card);
};
