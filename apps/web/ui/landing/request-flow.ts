// Plays the "how a hit travels" diagram: xcodebuild ⇄ warmbuild ⇄ cache.warmbuild.dev.
//
// Each round, Xcode sends a burst of lookups over the unix socket. The local tier answers some at
// once; the client gathers the rest for one batch window and sends them as one HTTPS batch. The
// edge answers with a bundle (the entry and the objects it names), the client checks every object
// against its SHA-256, and the answers go back to Xcode. docs/architecture.md, "Client" and
// "The hot path". Slowed down: the real window is 5 ms.
import { seededRandom } from "../content/diagrams/seeded-random.ts";
import { bindToViewport, SceneClock } from "./motion.ts";

const REQUESTS_PER_ROUND = { min: 9, max: 15 };
/** How spread out a burst of requests is. */
const BURST_MS = 900;
/** Share of lookups the local tier answers: an illustration, not a measurement. */
const LOCAL_SHARE = 0.25;
/** The batch window, slowed down from 5 ms so the gathering can be seen. */
const WINDOW_MS = 1200;
const LOCAL_WIRE_MS = 420;
const EDGE_WIRE_MS = 640;
const EDGE_WORK_MS = 260;
const VERIFY_MS = 300;
/** Answers fan back to Xcode one after another, a few milliseconds apart. */
const ANSWER_STAGGER_MS = 45;
const ROUND_GAP_MS = 1100;
/** The meter's scale: a batch this size fills it. Real batches hold up to 128 operations. */
const BATCH_SCALE = 16;
/** Lines the log keeps: the markup reserves exactly this many rows. */
const LOG_LINES = 5;

type PacketKind = "request" | "answer" | "batch" | "bundle";
type Direction = "out" | "back";

interface Scene {
  readonly root: HTMLElement;
  readonly clock: SceneClock;
  readonly random: () => number;
  readonly wires: { readonly local: HTMLElement; readonly edge: HTMLElement };
  readonly stations: { readonly client: HTMLElement; readonly edge: HTMLElement };
  readonly batchFill: HTMLElement;
  readonly batchCount: HTMLElement;
  readonly meters: Record<"requests" | "local" | "batches" | "remote", HTMLElement>;
  readonly log: HTMLElement;
}

const readScene = (root: HTMLElement): Scene => {
  const pick = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  return {
    root,
    clock: new SceneClock(),
    random: seededRandom(5),
    wires: { local: pick('[data-wire="local"]'), edge: pick('[data-wire="edge"]') },
    stations: { client: pick('[data-station="client"]'), edge: pick('[data-station="edge"]') },
    batchFill: pick("[data-batch-fill]"),
    batchCount: pick("[data-batch-count]"),
    meters: {
      requests: pick('[data-flow-meter="requests"]'),
      local: pick('[data-flow-meter="local"]'),
      batches: pick('[data-flow-meter="batches"]'),
      remote: pick('[data-flow-meter="remote"]'),
    },
    log: pick("[data-flow-log]"),
  };
};

/** A wire wider than tall runs left to right; stacked on a phone, it runs top to bottom. */
const travel = (wire: HTMLElement, direction: Direction) => {
  const horizontal = wire.offsetWidth >= wire.offsetHeight;
  const length = horizontal ? wire.offsetWidth : wire.offsetHeight;
  const axis = horizontal ? "translateX" : "translateY";
  const from = direction === "out" ? 0 : length;
  const to = direction === "out" ? length : 0;
  return [{ transform: `${axis}(${from}px)` }, { transform: `${axis}(${to}px)` }];
};

const sendPacket = (
  wire: HTMLElement,
  kind: PacketKind,
  direction: Direction,
  durationMs: number,
) => {
  const packet = document.createElement("span");
  packet.className = "packet";
  packet.dataset.kind = kind;
  wire.append(packet);
  const animation = packet.animate(travel(wire, direction), {
    duration: durationMs,
    easing: "cubic-bezier(0.4, 0, 0.2, 1)",
  });
  return animation.finished.then(() => packet.remove());
};

const add = (meter: HTMLElement, amount: number) => {
  meter.textContent = String(Number(meter.textContent) + amount);
};

/** Adds a line at the bottom of the log and drops the oldest, so it always holds LOG_LINES. */
const log = (scene: Scene, who: string, text: string) => {
  const line = document.createElement("li");
  const name = document.createElement("span");
  name.textContent = who;
  line.append(name, text);
  scene.log.append(line);
  while (scene.log.children.length > LOG_LINES) scene.log.firstElementChild!.remove();
};

const resetMeters = (scene: Scene) => {
  for (const meter of Object.values(scene.meters)) meter.textContent = "0";
  showBatch(scene, 0);
};

const showBatch = (scene: Scene, size: number) => {
  scene.batchCount.textContent = String(size);
  const fill = Math.min(1, size / BATCH_SCALE);
  scene.batchFill.style.transform = `scaleX(${fill})`;
};

const flash = async (scene: Scene, station: HTMLElement, durationMs: number) => {
  station.setAttribute("data-busy", "");
  await scene.clock.wait(durationMs);
  station.removeAttribute("data-busy");
};

/** One request from Xcode; resolves true when the local tier answered it. */
const request = async (scene: Scene, delayMs: number) => {
  await scene.clock.wait(delayMs);
  add(scene.meters.requests, 1);
  await sendPacket(scene.wires.local, "request", "out", LOCAL_WIRE_MS);
  const local = scene.random() < LOCAL_SHARE;
  if (local) {
    add(scene.meters.local, 1);
    void sendPacket(scene.wires.local, "answer", "back", LOCAL_WIRE_MS);
  }
  return local;
};

/** Sends a gathered batch to the edge and plays its answers back to Xcode. */
const roundTrip = async (scene: Scene, size: number) => {
  showBatch(scene, 0);
  add(scene.meters.batches, 1);
  log(scene, "warmbuild", `batch of ${size} operations → cache.warmbuild.dev`);
  await sendPacket(scene.wires.edge, "batch", "out", EDGE_WIRE_MS);
  await flash(scene, scene.stations.edge, EDGE_WORK_MS);
  log(scene, "edge", `${size} bundles: each entry with the objects it names`);
  await sendPacket(scene.wires.edge, "bundle", "back", EDGE_WIRE_MS);
  // Every object in the bundle is checked against its id before Xcode sees it.
  await flash(scene, scene.stations.client, VERIFY_MS);
  add(scene.meters.remote, size);
  log(scene, "warmbuild", "every object matches its SHA-256 → xcodebuild");
  for (let answer = 0; answer < size; answer += 1) {
    void sendPacket(scene.wires.local, "answer", "back", LOCAL_WIRE_MS);
    await scene.clock.wait(ANSWER_STAGGER_MS);
  }
};

const playRound = async (scene: Scene) => {
  const span = REQUESTS_PER_ROUND.max - REQUESTS_PER_ROUND.min;
  const count = REQUESTS_PER_ROUND.min + Math.round(scene.random() * span);
  log(scene, "xcodebuild", `${count} key lookups over the socket`);
  let gathered = 0;
  const requests = Array.from({ length: count }, async () => {
    const answeredLocally = await request(scene, scene.random() * BURST_MS);
    if (answeredLocally) return;
    gathered += 1;
    showBatch(scene, gathered);
  });
  await scene.clock.wait(WINDOW_MS);
  await Promise.all(requests);
  log(scene, "warmbuild", `${count - gathered} answered from the local tier`);
  if (gathered > 0) await roundTrip(scene, gathered);
};

const tell = async (scene: Scene) => {
  while (true) {
    await playRound(scene);
    await scene.clock.wait(ROUND_GAP_MS);
  }
};

export const playRequestFlow = (root: HTMLElement) => {
  const scene = readScene(root);
  // The markup shows one finished round for readers without motion; the story counts from zero.
  resetMeters(scene);
  bindToViewport(root, scene.clock);
  void tell(scene);
};
