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

const landFire = (window: HTMLElement, landed: boolean) => {
  window.closest("[data-race]")?.toggleAttribute("data-landed", landed);
};

const drawPane = (pane: RacePane, progress: number) => {
  const running = progress < 1;
  drawSquares(pane, progress, running);
  drawLog(pane, progress, running);
  pane.clock.textContent = clockText(progress * pane.seconds);
  pane.root.style.setProperty("--progress", progress.toFixed(4));
  pane.root.toggleAttribute("data-running", running);
  if (pane.run === "warm") landFire(pane.root, !running && progress > 0);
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

const TILT_DEGREES = 5;
const PERCENT = 100;

const setTilt = (root: HTMLElement, x: number, y: number) => {
  root.style.setProperty("--tilt-y", (x * TILT_DEGREES * 2).toFixed(2));
  root.style.setProperty("--tilt-x", (-y * TILT_DEGREES * 2).toFixed(2));
};

const lightWindow = (win: HTMLElement, event: PointerEvent) => {
  const box = win.getBoundingClientRect();
  win.style.setProperty("--mx", `${((event.clientX - box.left) / box.width) * PERCENT}%`);
  win.style.setProperty("--my", `${((event.clientY - box.top) / box.height) * PERCENT}%`);
  win.toggleAttribute("data-lit", true);
};

/** The windows lean towards the pointer and a light follows it across them. */
const followPointer = (root: HTMLElement) => {
  const race = root.querySelector<HTMLElement>(".race");
  const flat = matchMedia("(prefers-reduced-motion: reduce)").matches || innerWidth <= PHONE_MAX;
  if (!race || flat) return;
  const windows = [...race.querySelectorAll<HTMLElement>(".tw")];
  root.addEventListener("pointermove", (event) => {
    const box = root.getBoundingClientRect();
    setTilt(
      race,
      (event.clientX - box.left) / box.width - 0.5,
      (event.clientY - box.top) / box.height - 0.5,
    );
    for (const win of windows) lightWindow(win, event);
  });
  root.addEventListener("pointerleave", () => {
    setTilt(root, 0, 0);
    for (const win of windows) win.removeAttribute("data-lit");
  });
};

export const playRace = (root: HTMLElement) => {
  followPointer(root);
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
