export const FLAME_FRAMES: ReadonlyArray<ReadonlyArray<string>> = [
  [
    "......1....",
    ".....11....",
    ".....121...",
    ".1..12221..",
    ".11.122221.",
    ".121122321.",
    "12221233321",
    "12222334321",
    "12223344321",
    "12233444321",
    ".123444431.",
    "..1234431..",
    "...11111...",
  ],
  [
    ".....1.....",
    ".....11....",
    "....1221...",
    "1...12221..",
    "11..122221.",
    "121.123221.",
    "12211233321",
    "12222334321",
    "12223344321",
    "12233444321",
    ".123444431.",
    "..1234431..",
    "...11111...",
  ],
  [
    ".......1...",
    "......11...",
    "..1..1221..",
    "..1..12221.",
    ".121.122221",
    ".1221123321",
    "12222233321",
    "12222334321",
    "12223344321",
    "12233444321",
    ".123444431.",
    "..1234431..",
    "...11111...",
  ],
];

const COLUMNS = 11;
const ROWS = 13;
export const FLAME_SQUARE = 0.86;
export const FLAME_RADIUS = 0.2;

// The favicon has no stylesheet: keep these in step with site.css.
const HEAT_FILLS: Readonly<Record<string, string>> = {
  "1": "#d23a0c",
  "2": "#ff6a1f",
  "3": "#ffab45",
  "4": "#fff1c9",
};

const heatAt = (frame: ReadonlyArray<string>, x: number, y: number) => frame[y]?.[x] ?? ".";

const heatsOf = (x: number, y: number) =>
  FLAME_FRAMES.map((frame) => heatAt(frame, x, y).replace(".", "0")).join("");

const cells = () =>
  Array.from({ length: ROWS }, (_row, y) =>
    Array.from({ length: COLUMNS }, (_cell, x) => ({ x, y })),
  )
    .flat()
    .filter(({ x, y }) => heatsOf(x, y) !== "0".repeat(FLAME_FRAMES.length));

export const flameSquares = () => cells().map(({ x, y }) => ({ x, y, heats: heatsOf(x, y) }));

export const FLAME_VIEW_BOX = `-0.07 -0.07 ${COLUMNS} ${ROWS}`;

const squareHtml = (x: number, y: number) => {
  const heats = heatsOf(x, y);
  return (
    `<rect x="${x}" y="${y}" width="${FLAME_SQUARE}" height="${FLAME_SQUARE}" rx="${FLAME_RADIUS}" ` +
    `class="h${heats[0]}" data-heats="${heats}"/>`
  );
};

export const flameMarkSvg = () =>
  `<svg class="flame" viewBox="${FLAME_VIEW_BOX}" aria-hidden="true" data-flame>` +
  cells()
    .map(({ x, y }) => squareHtml(x, y))
    .join("") +
  `</svg>`;

const faviconSquare = (x: number, y: number, heat: string) =>
  `<rect x="${x}" y="${y}" width="${FLAME_SQUARE}" height="${FLAME_SQUARE}" rx="${FLAME_RADIUS}" ` +
  `fill="${HEAT_FILLS[heat]}"/>`;

export const flameFaviconSvg = () => {
  const frame = FLAME_FRAMES[0] ?? [];
  const squares = cells()
    .map(({ x, y }) => ({ x, y, heat: heatAt(frame, x, y) }))
    .filter(({ heat }) => heat !== ".")
    .map(({ x, y, heat }) => faviconSquare(x, y, heat))
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1.07 -0.07 13 13">${squares}</svg>\n`;
};
