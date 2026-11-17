// The hero's compile-job graph, rendered into the landing page at build time.
//
// An illustrative app of eleven modules in four layers. Every small square is one compile job.
// The static SVG shows the end of the story: a pull request's build after a push to main filled
// the cache, where every job hit except the ones the change reached. landing/build-graph.ts plays
// the story from the start when motion is allowed; without script or motion this is the frame.

export interface GraphModule {
  readonly id: string;
  readonly name: string;
  /** 0 builds first; a module depends only on modules in lower layers. */
  readonly layer: number;
  readonly jobs: number;
  readonly deps: ReadonlyArray<string>;
}

export const MODULES: ReadonlyArray<GraphModule> = [
  { id: "design", name: "DesignSystem", layer: 0, jobs: 12, deps: [] },
  { id: "network", name: "Networking", layer: 0, jobs: 14, deps: [] },
  { id: "store", name: "Persistence", layer: 0, jobs: 10, deps: [] },
  { id: "analytics", name: "Analytics", layer: 0, jobs: 8, deps: [] },
  { id: "catalog", name: "Catalog", layer: 1, jobs: 12, deps: ["design", "network", "store"] },
  { id: "accounts", name: "Accounts", layer: 1, jobs: 10, deps: ["network", "store"] },
  { id: "payments", name: "Payments", layer: 1, jobs: 12, deps: ["network", "analytics"] },
  { id: "cart", name: "Cart", layer: 2, jobs: 14, deps: ["catalog", "payments", "design"] },
  { id: "search", name: "Search", layer: 2, jobs: 10, deps: ["catalog", "analytics"] },
  { id: "checkout", name: "Checkout", layer: 2, jobs: 10, deps: ["payments", "accounts"] },
  { id: "app", name: "App", layer: 3, jobs: 8, deps: ["cart", "search", "checkout", "accounts"] },
];

/**
 * The pull request edits two files in Cart, so those two jobs miss. Cart's interface changed with
 * them, so the two App jobs that import it miss too. 116 of 120 hit: the 97% measured on billet.
 */
interface Miss {
  readonly module: string;
  readonly job: number;
  /** The file itself changed; otherwise the job misses because an interface it imports did. */
  readonly changed: boolean;
}

export const MISSES: ReadonlyArray<Miss> = [
  { module: "cart", job: 3, changed: true },
  { module: "cart", job: 10, changed: true },
  { module: "app", job: 1, changed: false },
  { module: "app", job: 6, changed: false },
];

export const JOB_COUNT = MODULES.reduce((sum, module) => sum + module.jobs, 0);
export const MISS_COUNT = MISSES.length;
export const HIT_COUNT = JOB_COUNT - MISS_COUNT;

// Geometry, in SVG user units. A job is a 12-unit square; a module lays its jobs out in two rows.
const CELL = 12;
const CELL_GAP = 4;
const CELL_PITCH = CELL + CELL_GAP;
const CELL_ROWS = 2;
const LABEL_HEIGHT = 16;
const MODULE_GAP = 22;
const LAYER_PITCH = 84;
const TOP = 12;
const GRAPH_WIDTH = 440;
// The cache store on the right: one slot per job, so a full cache is exactly one push to main.
const STORE_X = 476;
const STORE_COLUMNS = 6;
const STORE_CELL = 8;
const STORE_PITCH = 11;
export const VIEW_WIDTH = 560;
export const VIEW_HEIGHT = TOP + 3 * LAYER_PITCH + LABEL_HEIGHT + CELL_ROWS * CELL_PITCH + 8;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const columnsOf = (module: GraphModule) => Math.ceil(module.jobs / CELL_ROWS);

const moduleWidth = (module: GraphModule) => columnsOf(module) * CELL_PITCH - CELL_GAP;

const moduleHeight = LABEL_HEIGHT + CELL_ROWS * CELL_PITCH - CELL_GAP;

/** Each layer is one row of modules, centred in the graph's width. */
const layoutModules = (): Map<string, Box> => {
  const boxes = new Map<string, Box>();
  const layers = [...new Set(MODULES.map((module) => module.layer))];
  for (const layer of layers) {
    const row = MODULES.filter((module) => module.layer === layer);
    const modulesWidth = row.reduce((sum, module) => sum + moduleWidth(module), 0);
    const rowWidth = modulesWidth + (row.length - 1) * MODULE_GAP;
    let x = (GRAPH_WIDTH - rowWidth) / 2;
    const y = TOP + layer * LAYER_PITCH;
    for (const module of row) {
      boxes.set(module.id, { x, y, width: moduleWidth(module), height: moduleHeight });
      x += moduleWidth(module) + MODULE_GAP;
    }
  }
  return boxes;
};

/** Jobs fill a module column by column, two to a column. */
const jobPosition = (box: Box, job: number) => {
  const column = Math.floor(job / CELL_ROWS);
  const row = job % CELL_ROWS;
  return { x: box.x + column * CELL_PITCH, y: box.y + LABEL_HEIGHT + row * CELL_PITCH };
};

/** A dependency edge: from the bottom of the module depended on to the top of its dependent. */
const edgePath = (from: Box, to: Box) => {
  const x1 = from.x + from.width / 2;
  const y1 = from.y + from.height + 3;
  const x2 = to.x + to.width / 2;
  const y2 = to.y - 3;
  const bend = (y2 - y1) / 2;
  return `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
};

const missOf = (moduleId: string, job: number) =>
  MISSES.find((miss) => miss.module === moduleId && miss.job === job);

const renderJob = (module: GraphModule, box: Box, job: number, index: number) => {
  const { x, y } = jobPosition(box, job);
  const miss = missOf(module.id, job);
  const state = miss ? "built" : "hit";
  const changed = miss?.changed ? " data-changed" : "";
  return (
    `<rect class="job" x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" ` +
    `data-i="${index}" data-state="${state}"${miss ? " data-miss" : ""}${changed}/>`
  );
};

const renderModule = (module: GraphModule, box: Box, firstIndex: number) => {
  const jobs = Array.from({ length: module.jobs }, (_, job) =>
    renderJob(module, box, job, firstIndex + job),
  );
  return (
    `<g class="module" data-module="${module.id}" data-layer="${module.layer}">` +
    `<text class="module-name" x="${box.x}" y="${box.y + 10}">${module.name}</text>` +
    jobs.join("") +
    `</g>`
  );
};

const renderEdges = (boxes: Map<string, Box>) =>
  MODULES.flatMap((module) =>
    module.deps.map((dep) => {
      const path = edgePath(boxes.get(dep)!, boxes.get(module.id)!);
      return `<path class="edge" d="${path}" data-from="${dep}" data-to="${module.id}"/>`;
    }),
  ).join("");

const storeTop = () => {
  const rows = Math.ceil(JOB_COUNT / STORE_COLUMNS);
  const height = rows * STORE_PITCH - (STORE_PITCH - STORE_CELL);
  return (VIEW_HEIGHT - height) / 2 + 10;
};

const renderStore = () => {
  const top = storeTop();
  const slots = Array.from({ length: JOB_COUNT }, (_, i) => {
    const x = STORE_X + (i % STORE_COLUMNS) * STORE_PITCH;
    const y = top + Math.floor(i / STORE_COLUMNS) * STORE_PITCH;
    return (
      `<rect class="slot" x="${x}" y="${y}" width="${STORE_CELL}" height="${STORE_CELL}" ` +
      `rx="1.5" data-i="${i}" data-state="stored"/>`
    );
  });
  const width = STORE_COLUMNS * STORE_PITCH - (STORE_PITCH - STORE_CELL);
  return (
    `<g class="store">` +
    `<text class="store-name" x="${STORE_X}" y="${top - 22}">Cache</text>` +
    `<text class="store-host" x="${STORE_X}" y="${top - 10}">keys + objects</text>` +
    `<rect class="store-frame" x="${STORE_X - 6}" y="${top - 6}" width="${width + 12}" ` +
    `height="${Math.ceil(JOB_COUNT / STORE_COLUMNS) * STORE_PITCH + 9}" rx="5"/>` +
    slots.join("") +
    `</g>`
  );
};

export const buildGraphSvg = () => {
  const boxes = layoutModules();
  let index = 0;
  const modules = MODULES.map((module) => {
    const markup = renderModule(module, boxes.get(module.id)!, index);
    index += module.jobs;
    return markup;
  });
  return (
    `<svg class="graph-svg" viewBox="0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}" aria-hidden="true">` +
    `<g class="edges">${renderEdges(boxes)}</g>` +
    `<g class="modules">${modules.join("")}</g>` +
    renderStore() +
    `<g class="packets"></g>` +
    `</svg>`
  );
};
