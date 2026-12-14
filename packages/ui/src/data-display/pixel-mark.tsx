import "./pixel-mark.css";

const GRID_SIZE = 5;
const MIRRORED_COLUMNS = 3;
const HASH_SEED = 2166136261;
const HASH_PRIME = 16777619;
const HUE_COUNT = 5;

const hash = (text: string) => {
  let value = HASH_SEED;
  for (const char of text) {
    value = Math.imul(value ^ char.charCodeAt(0), HASH_PRIME) >>> 0;
  }
  return value;
};

/** Which cells of the 5×5 grid are filled. The left three columns come from the hash and the
 * right two mirror them, so every mark is symmetric like a small flame or figure. */
const filledCells = (seed: number) => {
  const cells: Array<{ readonly x: number; readonly y: number }> = [];
  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < MIRRORED_COLUMNS; x++) {
      const bit = (seed >>> (y * MIRRORED_COLUMNS + x)) & 1;
      if (bit === 0) continue;
      cells.push({ x, y });
      if (x < GRID_SIZE - MIRRORED_COLUMNS) cells.push({ x: GRID_SIZE - 1 - x, y });
    }
  }
  return cells;
};

/** A small pixel mark drawn from a name: the product's own square shape, one per account. */
export function PixelMark({ seed }: { readonly seed: string }) {
  const value = hash(seed);
  return (
    <svg
      className="pixel-mark"
      viewBox={`0 0 ${GRID_SIZE} ${GRID_SIZE}`}
      data-hue={value % HUE_COUNT}
      aria-hidden="true"
      shapeRendering="crispEdges"
    >
      {filledCells(value >>> 3).map(({ x, y }) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} />
      ))}
    </svg>
  );
}
