// Counts a figure up to the value its markup shows. The text ends exactly as it was written, and
// the box keeps its finished width while counting, so nothing beside it moves.

export interface CountOptions {
  readonly from: number;
  readonly to: number;
  readonly durationMs: number;
  readonly format: (value: number) => string;
  /** The text as the markup wrote it, put back at the end instead of the last formatted value. */
  readonly finished: string;
}

/** Ease-out: a count slows as it lands, the way an odometer settles. */
const easeOut = (progress: number) => 1 - (1 - progress) ** 3;

/** Holds the element at its finished width, measured before the first count is written. */
export const pinWidth = (element: HTMLElement) => {
  element.style.display = "inline-block";
  element.style.minWidth = `${element.getBoundingClientRect().width}px`;
};

/** Writes the count each frame and resolves once the finished text is back. */
export const countUp = (element: HTMLElement, options: CountOptions) => {
  const start = performance.now();
  element.textContent = options.format(options.from);
  return new Promise<void>((resolve) => {
    const frame = (now: number) => {
      const progress = Math.min(1, (now - start) / options.durationMs);
      if (progress >= 1) {
        element.textContent = options.finished;
        resolve();
        return;
      }
      const value = options.from + (options.to - options.from) * easeOut(progress);
      element.textContent = options.format(value);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
};
