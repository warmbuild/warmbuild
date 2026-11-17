// The measured comparison under the hero: both builds start together and their bars grow at the
// same speed, so the warm one stops at 212 of 521 seconds. The markup holds the finished bars and
// figures; this plays them once, when they first scroll into view.
import { onFirstView } from "./motion.ts";

/** How long the cold build's bar takes to fill; the warm one takes its measured share of it. */
const COLD_BAR_MS = 2400;

interface Row {
  readonly bar: HTMLElement;
  readonly figure: HTMLElement;
  /** Length against the cold build, from the markup's --to. */
  readonly share: number;
  readonly seconds: number;
}

const readRows = (race: HTMLElement): Row[] =>
  [...race.querySelectorAll<HTMLElement>(".race-row")].map((row) => {
    const bar = row.querySelector<HTMLElement>(".race-bar i")!;
    const figure = row.querySelector<HTMLElement>(".race-time b")!;
    return {
      bar,
      figure,
      share: Number(bar.style.getPropertyValue("--to")),
      seconds: Number(figure.textContent),
    };
  });

/** Counts the figure up with the bar; it ends on the measured value the markup already shows. */
const countSeconds = (row: Row, durationMs: number) => {
  const start = performance.now();
  const step = (now: number) => {
    const progress = Math.min(1, (now - start) / durationMs);
    row.figure.textContent = String(Math.round(row.seconds * progress));
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
};

const playRow = (row: Row) => {
  const durationMs = COLD_BAR_MS * row.share;
  row.bar.animate([{ transform: "scaleX(0)" }, { transform: `scaleX(${row.share})` }], {
    duration: durationMs,
    easing: "linear",
  });
  countSeconds(row, durationMs);
};

const hideRow = (row: Row) => {
  row.bar.style.setProperty("--p", "0");
  row.figure.textContent = "0";
};

const showRow = (row: Row) => {
  row.bar.style.removeProperty("--p");
};

export const playMeasuredRace = (race: HTMLElement) => {
  const belowFold = race.getBoundingClientRect().top >= innerHeight;
  // Already on screen at load, the finished bars stay: replaying them would look like a flicker.
  if (!belowFold) return;
  const rows = readRows(race);
  rows.forEach(hideRow);
  onFirstView(race, () => {
    for (const row of rows) {
      showRow(row);
      playRow(row);
    }
  });
};
