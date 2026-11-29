// A live fire behind the hero and the close: a small grid of heat values where every cell takes
// the heat of the cell under it, a little cooler and drifted sideways at random, so tongues rise
// and tear off on their own. The grid is drawn on a canvas a few dozen cells wide and blurred up
// to the section's size, which keeps it cheap and reads like a film still. Called only when motion
// is allowed; without it the static CSS tongues stay.

/** Grid size: coarse enough to stay cheap, fine enough for separate tongues after the blur. */
const COLUMNS = 96;
const ROWS = 72;
/** Heat levels, from cold (transparent) to the hottest colour: fine enough for smooth tips. */
const HEAT_MAX = 255;
/** A frame every 50 ms: fire reads as fire at 20 frames a second, and the CPU stays quiet. */
const FRAME_MS = 50;
/**
 * A cell cools by 0 to this many levels a row, at random. The spread is what tears the fire into
 * tongues; the mean (half of it) sets their height: about 255 / 3.5 rows, the grid's full height
 * at the middle root, less toward the edges.
 */
const COOLING_MAX = 7;
/** The bed burns this much hotter or cooler per column and frame, so tongues come and go. */
const BED_FLICKER = 0.3;
/** Share of rows in which heat drifts sideways; the rest rises straight, so tongues stay tall. */
const DRIFT = 0.3;
/** Hot spots along the bed, each the root of one tongue. */
const ROOTS = 7;
/** A root's half-width, in columns, and how far it wanders each frame. */
const ROOT_RADIUS = 7;
const ROOT_WANDER = 0.35;

/**
 * Cold to hot: dark red, the ember of the brand, then amber at the root. It stops at amber, with
 * no white-hot yellow, so the fire stays dim enough to read the headline over.
 */
const STOPS: ReadonlyArray<readonly [number, readonly [number, number, number, number]]> = [
  [0, [40, 6, 2, 0]],
  [0.25, [120, 24, 6, 120]],
  [0.45, [210, 58, 12, 205]],
  [0.7, [255, 106, 31, 240]],
  [0.92, [255, 176, 74, 250]],
  [1, [255, 176, 74, 250]],
];

const mix = (from: number, to: number, share: number) => Math.round(from + (to - from) * share);

const colourAt = (share: number) => {
  const upper = STOPS.findIndex(([at]) => at >= share);
  if (upper <= 0) return STOPS[0]![1];
  const [fromAt, from] = STOPS[upper - 1]!;
  const [toAt, to] = STOPS[upper]!;
  const local = (share - fromAt) / (toAt - fromAt);
  return [0, 1, 2, 3].map((channel) => mix(from[channel]!, to[channel]!, local));
};

const PALETTE = Array.from({ length: HEAT_MAX + 1 }, (_, heat) => colourAt(heat / HEAT_MAX));

/** The fire is a mound: roots in the middle burn full, roots toward the edges weaker. */
const mound = (column: number) => {
  const fromMiddle = Math.abs(column / (COLUMNS - 1) - 0.5) * 2;
  return Math.cos((fromMiddle * Math.PI) / 2);
};

const spreadRoots = () =>
  Array.from({ length: ROOTS }, (_, index) => ((index + 0.5) / ROOTS) * COLUMNS);

/** Each root drifts a little and stays on the bed, so the tongues sway instead of standing. */
const wander = (roots: Array<number>) => {
  for (let index = 0; index < roots.length; index += 1) {
    const moved = roots[index]! + (Math.random() * 2 - 1) * ROOT_WANDER;
    roots[index] = Math.min(COLUMNS - 1, Math.max(0, moved));
  }
};

/** A column's heat: the nearest root's, falling off over ROOT_RADIUS columns. */
const bedHeat = (column: number, roots: ReadonlyArray<number>) => {
  const nearest = Math.min(...roots.map((root) => Math.abs(root - column)));
  const fromRoot = Math.max(0, 1 - nearest / ROOT_RADIUS);
  const flicker = 1 - BED_FLICKER + Math.random() * BED_FLICKER;
  return Math.round(HEAT_MAX * fromRoot * mound(column) * flicker);
};

const lightBed = (heat: Uint8Array, roots: Array<number>) => {
  wander(roots);
  const bottom = (ROWS - 1) * COLUMNS;
  for (let column = 0; column < COLUMNS; column += 1) {
    heat[bottom + column] = bedHeat(column, roots);
  }
};

const sideways = () => {
  if (Math.random() >= DRIFT) return 0;
  return Math.random() < 0.5 ? -1 : 1;
};

/** One cell takes the heat of the cell below it, cooled a little, drifted by -1..1. */
const rise = (heat: Uint8Array, below: number) => {
  const cooling = Math.floor(Math.random() * (COOLING_MAX + 1));
  const drift = sideways();
  const target = below - COLUMNS + drift;
  if (target < 0) return;
  heat[target] = Math.max(0, heat[below]! - cooling);
};

const step = (heat: Uint8Array) => {
  for (let below = COLUMNS; below < COLUMNS * ROWS; below += 1) rise(heat, below);
};

const paint = (heat: Uint8Array, image: ImageData) => {
  for (let cell = 0; cell < heat.length; cell += 1) {
    const colour = PALETTE[heat[cell]!]!;
    image.data.set(colour, cell * 4);
  }
};

/** Runs one fire on its canvas while the section is on screen and the tab is visible. */
const burn = (canvas: HTMLCanvasElement) => {
  const context = canvas.getContext("2d");
  if (!context) return;
  const heat = new Uint8Array(COLUMNS * ROWS);
  const image = context.createImageData(COLUMNS, ROWS);
  const roots = spreadRoots();
  let timer = 0;
  let onScreen = false;
  const frame = () => {
    lightBed(heat, roots);
    step(heat);
    paint(heat, image);
    context.putImageData(image, 0, 0);
  };
  const update = () => {
    const shouldRun = onScreen && !document.hidden;
    if (shouldRun && timer === 0) timer = window.setInterval(frame, FRAME_MS);
    if (!shouldRun && timer !== 0) {
      window.clearInterval(timer);
      timer = 0;
    }
  };
  const watch = (entries: ReadonlyArray<IntersectionObserverEntry>) => {
    onScreen = entries.some((entry) => entry.isIntersecting);
    update();
  };
  new IntersectionObserver(watch).observe(canvas);
  document.addEventListener("visibilitychange", update);
};

const fireCanvas = () => {
  const canvas = document.createElement("canvas");
  canvas.className = "fire";
  canvas.width = COLUMNS;
  canvas.height = ROWS;
  canvas.setAttribute("aria-hidden", "true");
  return canvas;
};

/** Replaces each section's static tongues with a live fire. */
export const lightFires = () => {
  for (const tongues of document.querySelectorAll<HTMLElement>(".tongues")) {
    const canvas = fireCanvas();
    tongues.append(canvas);
    tongues.toggleAttribute("data-live", true);
    burn(canvas);
  }
};
