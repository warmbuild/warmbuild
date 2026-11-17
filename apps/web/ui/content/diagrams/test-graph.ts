// The test-selection diagram, rendered into the landing page at build time.
//
// An illustrative reference graph: each dot is a Swift file, each square a test file, and a line
// joins a file to one that declares a type it names. Test selection runs the test files within
// two links of a changed file (docs/test-selection.md). For each example change the distances are
// computed here and written into the markup (data-h<example>), so landing/test-graph.ts only steps
// the ripple through them with nodeState and linkState. Without motion the page shows the first
// example's result.
import { seededRandom } from "./seeded-random.ts";

/** How many links a change reaches: the shipped selection's default. */
export const REACH = 2;

const COLUMNS = 9;
const ROWS = 5;
const VIEW_WIDTH = 560;
const VIEW_HEIGHT = 300;
const MARGIN_X = 36;
const MARGIN_Y = 30;
/** Each file is joined to its nearest neighbours, which keeps the graph local like a real app's. */
const NEIGHBOURS = 2;
/** Grid positions (row * COLUMNS + column) that hold test files. */
const TEST_FILES = new Set([1, 6, 10, 16, 20, 25, 29, 33, 37, 43]);
/** The changed file in each example the animation steps through. */
export const CHANGES = [21, 12, 31] as const;

interface Node {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly test: boolean;
}

const layoutNodes = (): Node[] => {
  const random = seededRandom(11);
  const stepX = (VIEW_WIDTH - 2 * MARGIN_X) / (COLUMNS - 1);
  const stepY = (VIEW_HEIGHT - 2 * MARGIN_Y) / (ROWS - 1);
  const jitter = 0.32;
  return Array.from({ length: COLUMNS * ROWS }, (_, id) => {
    const column = id % COLUMNS;
    const row = Math.floor(id / COLUMNS);
    const x = MARGIN_X + column * stepX + (random() - 0.5) * stepX * jitter;
    const y = MARGIN_Y + row * stepY + (random() - 0.5) * stepY * jitter;
    return { id, x: Math.round(x), y: Math.round(y), test: TEST_FILES.has(id) };
  });
};

const distance = (a: Node, b: Node) => Math.hypot(a.x - b.x, a.y - b.y);

/** Undirected edges as [lower id, higher id], each once. */
const linkNodes = (nodes: ReadonlyArray<Node>): Array<readonly [number, number]> => {
  const keys = new Set<string>();
  const edges: Array<readonly [number, number]> = [];
  for (const node of nodes) {
    const nearest = nodes
      .filter((other) => other.id !== node.id)
      .sort((a, b) => distance(node, a) - distance(node, b))
      .slice(0, NEIGHBOURS);
    for (const other of nearest) {
      const pair = [Math.min(node.id, other.id), Math.max(node.id, other.id)] as const;
      const key = pair.join("-");
      if (keys.has(key)) continue;
      keys.add(key);
      edges.push(pair);
    }
  }
  return edges;
};

const neighboursOf = (node: number, edges: ReadonlyArray<readonly [number, number]>) => {
  const ends: number[] = [];
  for (const [a, b] of edges) {
    if (a === node) ends.push(b);
    if (b === node) ends.push(a);
  }
  return ends;
};

/** Links from `start` to every node, breadth first; unreachable nodes are left out. */
const hopsFrom = (start: number, edges: ReadonlyArray<readonly [number, number]>) => {
  const hops = new Map<number, number>([[start, 0]]);
  let frontier = [start];
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const node of frontier) {
      for (const other of neighboursOf(node, edges)) {
        if (hops.has(other)) continue;
        hops.set(other, hops.get(node)! + 1);
        next.push(other);
      }
    }
    frontier = next;
  }
  return hops;
};

/** One attribute per example: the hop count when within reach, otherwise nothing. */
const hopAttributes = (id: number, hopMaps: ReadonlyArray<Map<number, number>>) =>
  hopMaps
    .map((hops, example) => {
      const hop = hops.get(id);
      return hop !== undefined && hop <= REACH ? ` data-h${example}="${hop}"` : "";
    })
    .join("");

/** The hop at which a link lights: when it leads one hop further out, within reach. */
const linkHop = (a: number, b: number, hops: Map<number, number>) => {
  const ha = hops.get(a);
  const hb = hops.get(b);
  if (ha === undefined || hb === undefined) return undefined;
  const outward = Math.abs(ha - hb) === 1;
  const far = Math.max(ha, hb);
  return outward && far <= REACH ? far : undefined;
};

const edgeAttributes = (a: number, b: number, hopMaps: ReadonlyArray<Map<number, number>>) =>
  hopMaps
    .map((hops, example) => {
      const hop = linkHop(a, b, hops);
      return hop === undefined ? "" : ` data-h${example}="${hop}"`;
    })
    .join("");

export type NodeState = "changed" | "reach" | "run" | "skip" | "idle";

/** What a node shows once the ripple has travelled `wave` links from the changed file. */
export const nodeState = (hop: number | undefined, test: boolean, wave: number): NodeState => {
  if (hop === 0) return "changed";
  const reached = hop !== undefined && hop <= wave;
  if (test) return reached ? "run" : "skip";
  return reached ? "reach" : "idle";
};

/** A link lights once the ripple has crossed it. */
export const linkState = (hop: number | undefined, wave: number) =>
  hop !== undefined && hop <= wave ? "on" : "idle";

export interface TestGraphCounts {
  readonly tests: number;
  /** Test files each example runs, in the order of CHANGES. */
  readonly selected: ReadonlyArray<number>;
}

const graph = () => {
  const nodes = layoutNodes();
  const edges = linkNodes(nodes);
  const hopMaps = CHANGES.map((change) => hopsFrom(change, edges));
  return { nodes, edges, hopMaps };
};

export const testGraphCounts = (): TestGraphCounts => {
  const { nodes, hopMaps } = graph();
  const tests = nodes.filter((node) => node.test);
  const selected = hopMaps.map((hops) => {
    const reached = tests.filter((node) => (hops.get(node.id) ?? Infinity) <= REACH);
    return reached.length;
  });
  return { tests: tests.length, selected };
};

const TEST_SIZE = 9;
const FILE_RADIUS = 4;

/** Nodes and links carry the first example's finished state: the frame shown without motion. */
const renderNode = (node: Node, hopMaps: ReadonlyArray<Map<number, number>>) => {
  const hops = hopAttributes(node.id, hopMaps);
  const state = nodeState(hopMaps[0]!.get(node.id), node.test, REACH);
  if (node.test) {
    const x = node.x - TEST_SIZE / 2;
    const y = node.y - TEST_SIZE / 2;
    return (
      `<rect class="node" data-test x="${x}" y="${y}" ` +
      `width="${TEST_SIZE}" height="${TEST_SIZE}" rx="2" ` +
      `data-state="${state}"${hops}/>`
    );
  }
  return (
    `<circle class="node" cx="${node.x}" cy="${node.y}" r="${FILE_RADIUS}" ` +
    `data-state="${state}"${hops}/>`
  );
};

/** The static frame is the first example: its nodes and edges carry the state the CSS draws. */
export const testGraphSvg = () => {
  const { nodes, edges, hopMaps } = graph();
  const lines = edges.map(([a, b]) => {
    const from = nodes[a]!;
    const to = nodes[b]!;
    const state = linkState(linkHop(a, b, hopMaps[0]!), REACH);
    return (
      `<line class="link" x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" ` +
      `data-state="${state}"${edgeAttributes(a, b, hopMaps)}/>`
    );
  });
  const ring = nodes[CHANGES[0]]!;
  return (
    `<svg class="tg-svg" viewBox="0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}" aria-hidden="true">` +
    `<g class="links">${lines.join("")}</g>` +
    `<circle class="ripple" cx="${ring.x}" cy="${ring.y}" r="0"/>` +
    `<g class="nodes">${nodes.map((node) => renderNode(node, hopMaps)).join("")}</g>` +
    `</svg>`
  );
};
