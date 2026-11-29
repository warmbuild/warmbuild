// The race on the Mac's screen (content/race.ts): both builds start together when the screen comes
// into view and run on one clock, so the build with Warmbuild finishes first. The markup is the
// finished race; this only rewinds it and plays it forward.
import { clockText, RACE_TASKS_END, type RaceRun } from "../content/race.ts";

/** A minute of build time plays in a second: the slower build still ends within ten seconds. */
const MS_PER_BUILD_SECOND = 1000 / 60;
/** How much of the screen shows before the race starts, so it is watched from the beginning. */
const START_VISIBLE = 0.45;
/** The desktop is drawn at this width; above PHONE_MAX it is scaled as one picture. */
const DESK_WIDTH = 1200;
const PHONE_MAX = 760;
/** The newest squares glow white-hot for a moment: about one frame's worth of compile tasks. */
const FRESH_SQUARES = 4;

interface RacePane {
  readonly root: HTMLElement;
  readonly run: RaceRun;
  readonly seconds: number;
  readonly squares: ReadonlyArray<HTMLElement>;
  readonly lines: ReadonlyArray<HTMLElement>;
  readonly clock: HTMLElement;
  readonly end: HTMLElement;
  readonly result: HTMLElement;
}

/** A repeatable shuffle, so squares fill scattered, like tasks on many cores, the same each time. */
const scattered = <T>(items: ReadonlyArray<T>) =>
  items
    .map((item, index) => ({ item, key: Math.sin(index * 78.233) * 43758.5453 }))
    .map(({ item, key }) => ({ item, key: key - Math.floor(key) }))
    .toSorted((left, right) => left.key - right.key)
    .map(({ item }) => item);

const readPane = (root: HTMLElement): RacePane | undefined => {
  const clock = root.querySelector<HTMLElement>("[data-clock]");
  const end = root.querySelector<HTMLElement>(".tw-end");
  const result = root.querySelector<HTMLElement>(".tw-result");
  const run = root.dataset["run"];
  if (!clock || !end || !result || (run !== "cold" && run !== "warm")) return undefined;
  return {
    root,
    run,
    seconds: Number(root.dataset["seconds"]),
    squares: scattered([...root.querySelectorAll<HTMLElement>(".tw-tasks i")]),
    lines: [...root.querySelectorAll<HTMLElement>(".tw-log li")],
    clock,
    end,
    result,
  };
};

const setOff = (element: HTMLElement, off: boolean) => {
  element.toggleAttribute("data-off", off);
};

/** Lit squares, with the last few just finished (white-hot) while the build runs. */
const drawSquares = (pane: RacePane, progress: number, running: boolean) => {
  const tasksDone = Math.min(1, progress / RACE_TASKS_END[pane.run]);
  const lit = Math.floor(tasksDone * pane.squares.length);
  pane.squares.forEach((square, index) => {
    setOff(square, index >= lit);
    square.toggleAttribute("data-fresh", running && index < lit && index >= lit - FRESH_SQUARES);
  });
};

/** Printed lines; the newest one carries a spinner while the build runs. */
const drawLog = (pane: RacePane, progress: number, running: boolean) => {
  const printed = pane.lines.filter((line) => Number(line.dataset["at"]) <= progress);
  const newest = printed.at(-1);
  for (const line of pane.lines) {
    setOff(line, !printed.includes(line));
    line.toggleAttribute("data-current", running && line === newest);
  }
};

/** Draws one window at a point of its build, `progress` from 0 to 1. */
const drawPane = (pane: RacePane, progress: number) => {
  const running = progress < 1;
  drawSquares(pane, progress, running);
  drawLog(pane, progress, running);
  pane.clock.textContent = clockText(progress * pane.seconds);
  pane.root.style.setProperty("--progress", progress.toFixed(4));
  pane.root.toggleAttribute("data-running", running);
  pane.root.toggleAttribute("data-done", !running && progress > 0);
  pane.end.toggleAttribute("data-running", running);
  setOff(pane.result, running);
};

const buildProgress = (pane: RacePane, elapsedMs: number) =>
  Math.min(1, elapsedMs / MS_PER_BUILD_SECOND / pane.seconds);

const play = (panes: ReadonlyArray<RacePane>, onDone: () => void) => {
  const start = performance.now();
  const frame = (now: number) => {
    const elapsed = now - start;
    for (const pane of panes) drawPane(pane, buildProgress(pane, elapsed));
    const finished = panes.every((pane) => buildProgress(pane, elapsed) >= 1);
    if (finished) onDone();
    else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};

const playWhenSeen = (root: HTMLElement, start: () => void) => {
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      start();
    },
    { threshold: START_VISIBLE },
  );
  observer.observe(root);
};

/** Scales the desktop like a screenshot; on a phone the panes stack at full size instead. */
export const fitDesk = (root: HTMLElement) => {
  const fit = root.querySelector<HTMLElement>("[data-screen-fit]");
  const desk = root.querySelector<HTMLElement>("[data-desk]");
  if (!fit || !desk) return;
  const scale = () => {
    const phone = innerWidth <= PHONE_MAX;
    desk.style.transform = phone ? "" : `scale(${fit.clientWidth / DESK_WIDTH})`;
  };
  scale();
  new ResizeObserver(scale).observe(fit);
};

export const playRace = (root: HTMLElement) => {
  const panes = [...root.querySelectorAll<HTMLElement>(".tw")]
    .map(readPane)
    .filter((pane): pane is RacePane => pane !== undefined);
  const replay = root.querySelector<HTMLButtonElement>("[data-replay]");
  if (panes.length === 0 || !replay) return;
  const start = () => {
    replay.hidden = true;
    play(panes, () => {
      replay.hidden = false;
    });
  };
  for (const pane of panes) drawPane(pane, 0);
  replay.addEventListener("click", start);
  playWhenSeen(root, start);
};
