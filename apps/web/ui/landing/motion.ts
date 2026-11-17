// Shared timing for the landing page's diagrams.
//
// Each diagram is a story written as an async function that awaits its own SceneClock. The clock
// only advances while the diagram is on screen and the tab is visible, so a story never runs
// unseen and picks up exactly where it stopped. Everything moves by changing colours, opacity and
// transforms, never sizes, so nothing on the page shifts.

/** The longest step the clock takes in one frame: a stalled frame resumes instead of skipping. */
const MAX_FRAME_MS = 50;

export const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Waiter {
  readonly at: number;
  readonly resolve: () => void;
}

export class SceneClock {
  #now = 0;
  #lastFrame: number | undefined;
  #frame = 0;
  #active = false;
  #waiters: Waiter[] = [];

  get now() {
    return this.#now;
  }

  wait(ms: number) {
    return this.until(this.#now + ms);
  }

  until(at: number) {
    return new Promise<void>((resolve) => {
      this.#waiters.push({ at, resolve });
      this.#schedule();
    });
  }

  setActive(active: boolean) {
    this.#active = active;
    if (active) {
      this.#schedule();
      return;
    }
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#lastFrame = undefined;
  }

  #schedule() {
    const idle = this.#frame === 0;
    if (!this.#active || !idle || this.#waiters.length === 0) return;
    this.#frame = requestAnimationFrame(this.#tick);
  }

  #tick = (time: number) => {
    this.#frame = 0;
    const elapsed = this.#lastFrame === undefined ? 0 : time - this.#lastFrame;
    this.#lastFrame = time;
    this.#now += Math.min(elapsed, MAX_FRAME_MS);
    this.#resolveDue();
    this.#schedule();
  };

  #resolveDue() {
    const due = this.#waiters.filter((waiter) => waiter.at <= this.#now);
    this.#waiters = this.#waiters.filter((waiter) => waiter.at > this.#now);
    for (const waiter of due) waiter.resolve();
  }
}

/**
 * Runs `clock` only while `root` is in view and the tab is visible, and pauses the root's own
 * animations (packets, pulses) along with it.
 */
export const bindToViewport = (root: Element, clock: SceneClock) => {
  let inView = false;
  const sync = () => {
    const active = inView && !document.hidden;
    clock.setActive(active);
    for (const animation of root.getAnimations({ subtree: true })) {
      if (active) animation.play();
      else animation.pause();
    }
  };
  const observer = new IntersectionObserver((entries) => {
    inView = entries.some((entry) => entry.isIntersecting);
    sync();
  });
  observer.observe(root);
  document.addEventListener("visibilitychange", sync);
};

/** Calls `start` once, the first time `root` scrolls into view. */
export const onFirstView = (root: Element, start: () => void, threshold = 0.3) => {
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      start();
    },
    { threshold },
  );
  observer.observe(root);
};

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Moves a dot from `from` to `to` with a slight arc, and removes it when it lands. */
export const flyDot = (layer: SVGGElement, from: Point, to: Point, durationMs: number) => {
  const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  dot.setAttribute("class", "packet");
  dot.setAttribute("r", "2.2");
  layer.append(dot);
  // The midpoint lifts a little, so packets read as thrown, not slid.
  const lift = Math.min(18, Math.abs(to.x - from.x) * 0.12);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - lift };
  const animation = dot.animate(
    [
      { transform: `translate(${from.x}px, ${from.y}px)`, opacity: 0 },
      { transform: `translate(${mid.x}px, ${mid.y}px)`, opacity: 1, offset: 0.5 },
      { transform: `translate(${to.x}px, ${to.y}px)`, opacity: 0.6 },
    ],
    { duration: durationMs, easing: "cubic-bezier(0.45, 0, 0.25, 1)" },
  );
  return animation.finished.then(() => dot.remove());
};
