// The measured figures under the hero (97% of lookups hit, 34 of 505 tests run) count up from zero
// the first time they come into view. The markup holds the finished figure, which is what shows
// without script or with reduced motion.
import { countUp, pinWidth } from "./count-up.ts";
import { onFirstView } from "./motion.ts";

/** Short: the figure is the point, the count only draws the eye to it. */
const COUNT_MS = 900;
/** The whole figure in view, so the count is seen from zero. */
const VIEW_THRESHOLD = 0.9;

const INTEGER = /^\d+$/;

/** The figure's leading number as its own element, so it can be pinned and rewritten alone. */
const numberOf = (figure: Element): HTMLElement | undefined => {
  const first = figure.firstChild;
  const text = first?.textContent?.trim() ?? "";
  if (first?.nodeType !== Node.TEXT_NODE || !INTEGER.test(text)) return undefined;
  const number = document.createElement("span");
  number.textContent = text;
  first.replaceWith(number);
  return number;
};

const bindFigure = (figure: HTMLElement) => {
  const number = numberOf(figure);
  if (!number) return;
  const finished = number.textContent ?? "";
  // Equal-width digits: with the font's own, a passing "88" is wider than the finished "97".
  number.style.fontVariantNumeric = "tabular-nums";
  pinWidth(number);
  // Digits grow leftwards from the unit beside them, the way the finished figure reads.
  number.style.textAlign = "right";
  number.textContent = "0";
  const count = () =>
    void countUp(number, {
      from: 0,
      to: Number(finished),
      durationMs: COUNT_MS,
      format: (value) => String(Math.round(value)),
      finished,
    });
  onFirstView(figure, count, VIEW_THRESHOLD);
};

export const playStatCounts = () => {
  for (const figure of document.querySelectorAll<HTMLElement>(".stat-fig")) bindFigure(figure);
};
