import { clockText, RACE_TASKS_END, type RaceRun } from "@warmbuild/content/landing/race";

const MS_PER_BUILD_SECOND = 1000 / 60;
const START_VISIBLE = 0.45;
const DESK_WIDTH = 1200;
const PHONE_MAX = 760;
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

const drawSquares = (pane: RacePane, progress: number, running: boolean) => {
  const tasksDone = Math.min(1, progress / RACE_TASKS_END[pane.run]);
  const lit = Math.floor(tasksDone * pane.squares.length);
  pane.squares.forEach((square, index) => {
    setOff(square, index >= lit);
    square.toggleAttribute("data-fresh", running && index < lit && index >= lit - FRESH_SQUARES);
  });
};

const drawLog = (pane: RacePane, progress: number, running: boolean) => {
  const printed = pane.lines.filter((line) => Number(line.dataset["at"]) <= progress);
  const newest = printed.at(-1);
  for (const line of pane.lines) {
    setOff(line, !printed.includes(line));
    line.toggleAttribute("data-current", running && line === newest);
  }
};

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
  const range = root.querySelector<HTMLElement>("[data-range]");
  if (panes.length === 0 || !replay) return;
  const showRange = (shown: boolean) => range?.toggleAttribute("data-off", !shown);
  const start = () => {
    replay.hidden = true;
    showRange(false);
    play(panes, () => {
      replay.hidden = false;
      showRange(true);
    });
  };
  for (const pane of panes) drawPane(pane, 0);
  showRange(false);
  replay.addEventListener("click", start);
  playWhenSeen(root, start);
};
