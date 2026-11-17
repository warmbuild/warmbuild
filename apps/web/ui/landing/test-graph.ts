// Plays the test-selection diagram (content/diagrams/test-graph.ts draws it).
//
// For each example change in turn: the changed file shows alone, a ripple spreads one link, then
// two, and the test files it reached light up; the count of test files that run follows. Each
// node's hop count per example is in the markup (data-h<example>), so this only steps the waves.
import { CHANGES, linkState, nodeState, REACH } from "../content/diagrams/test-graph.ts";
import { bindToViewport, SceneClock } from "./motion.ts";

/** How long the ripple takes to travel one link. */
const HOP_MS = 520;
const HOLD_MS = 2800;
const PAUSE_MS = 500;
/** How far the ripple ring grows, in the SVG's units: past the second hop of a typical change. */
const RIPPLE_RADIUS = 150;

interface Scene {
  readonly clock: SceneClock;
  readonly nodes: ReadonlyArray<SVGGraphicsElement>;
  readonly links: ReadonlyArray<SVGLineElement>;
  readonly ripple: SVGCircleElement;
  readonly selected: HTMLElement;
}

const readScene = (root: HTMLElement): Scene => ({
  clock: new SceneClock(),
  nodes: [...root.querySelectorAll<SVGGraphicsElement>(".node")],
  links: [...root.querySelectorAll<SVGLineElement>(".link")],
  ripple: root.querySelector<SVGCircleElement>(".ripple")!,
  selected: root.querySelector<HTMLElement>("[data-tg-selected]")!,
});

const hopOf = (element: SVGElement, example: number) => {
  const value = element.dataset[`h${example}`];
  return value === undefined ? undefined : Number(value);
};

/** Draws an example as it looks once the ripple has travelled `wave` links. */
const drawWave = (scene: Scene, example: number, wave: number) => {
  for (const node of scene.nodes) {
    const test = node.hasAttribute("data-test");
    node.dataset.state = nodeState(hopOf(node, example), test, wave);
  }
  for (const link of scene.links) {
    link.dataset.state = linkState(hopOf(link, example), wave);
  }
};

const runningTests = (scene: Scene) =>
  scene.nodes.filter((node) => node.dataset.state === "run").length;

const sendRipple = (scene: Scene, example: number) => {
  const changed = scene.nodes.find((node) => hopOf(node, example) === 0)!;
  const box = changed.getBBox();
  scene.ripple.setAttribute("cx", String(box.x + box.width / 2));
  scene.ripple.setAttribute("cy", String(box.y + box.height / 2));
  scene.ripple.animate(
    [
      { r: "0px", opacity: 0.9 },
      { r: `${RIPPLE_RADIUS}px`, opacity: 0 },
    ],
    { duration: HOP_MS * (REACH + 1), easing: "cubic-bezier(0.2, 0.6, 0.3, 1)" },
  );
};

const playExample = async (scene: Scene, example: number) => {
  drawWave(scene, example, 0);
  scene.selected.textContent = "0";
  await scene.clock.wait(PAUSE_MS);
  sendRipple(scene, example);
  for (let wave = 1; wave <= REACH; wave += 1) {
    await scene.clock.wait(HOP_MS);
    drawWave(scene, example, wave);
    scene.selected.textContent = String(runningTests(scene));
  }
  await scene.clock.wait(HOLD_MS);
};

const tell = async (scene: Scene) => {
  // The static frame is example 0, already complete: hold it, then move on to the next one.
  await scene.clock.wait(HOLD_MS);
  let example = 1;
  while (true) {
    await playExample(scene, example);
    example = (example + 1) % CHANGES.length;
  }
};

export const playTestGraph = (root: HTMLElement) => {
  const scene = readScene(root);
  bindToViewport(root, scene.clock);
  void tell(scene);
};
