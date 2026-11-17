// Plays the hero's compile-job graph (content/diagrams/build-graph.ts draws it).
//
// The story, looped:
//   1. A push to main builds cold. Jobs compile in parallel lanes, a module only after the modules
//      it imports, and each result is written to the cache under its key.
//   2. A pull request that changed two files in Cart builds next. Every job asks the cache for its
//      key: 116 come back, the 4 the change reached miss and compile.
// The page first shows the end of step 2 (the static frame) and holds it before playing.
import { MISSES, MODULES, type GraphModule } from "../content/diagrams/build-graph.ts";
import { seededRandom } from "../content/diagrams/seeded-random.ts";
import { bindToViewport, flyDot, SceneClock, type Point } from "./motion.ts";

/** Compile jobs that run at once: about the parallelism of a Mac building a modular app. */
const LANES = 8;
/** Compile time per job, slowed down: long enough to watch, short enough to keep the loop brief. */
const COMPILE_MS = { min: 260, max: 620 };
/** A hit is a key lookup plus a fetch: a fraction of a compile, and the packet's flight. */
const HIT_MS = { min: 180, max: 300 };
/** An upload's flight from a finished job to its slot in the cache. */
const PACKET_MS = 420;
/** A hit's answer flies no longer than the shortest hit, so it lands before the job is done. */
const ANSWER_MS = HIT_MS.min;
const OPENING_HOLD_MS = 2200;
const COOL_DOWN_MS = 700;
const BETWEEN_BUILDS_MS = 1400;
const CLOSING_HOLD_MS = 3600;

type JobState = "cold" | "compiling" | "built" | "hit";

interface Job {
  readonly module: GraphModule;
  readonly element: SVGRectElement;
  readonly slot: SVGRectElement;
  readonly miss: boolean;
  readonly changed: boolean;
}

interface PlannedJob {
  readonly job: Job;
  readonly start: number;
  readonly end: number;
}

interface Scene {
  readonly root: HTMLElement;
  readonly clock: SceneClock;
  readonly jobs: ReadonlyArray<Job>;
  readonly packets: SVGGElement;
  readonly edges: ReadonlyArray<SVGPathElement>;
  readonly meters: Record<"hits" | "built" | "keys", HTMLElement>;
  readonly phases: ReadonlyArray<HTMLElement>;
}

const readScene = (root: HTMLElement): Scene => {
  const svg = root.querySelector<SVGSVGElement>(".graph-svg")!;
  const slots = [...svg.querySelectorAll<SVGRectElement>(".slot")];
  const jobs: Job[] = [];
  for (const module of MODULES) {
    const group = svg.querySelector(`[data-module="${module.id}"]`)!;
    const elements = [...group.querySelectorAll<SVGRectElement>(".job")];
    elements.forEach((element, job) => {
      const miss = MISSES.find((entry) => entry.module === module.id && entry.job === job);
      // Every job has its own slot in the cache, at the job's index in the whole graph.
      const slot = slots[Number(element.dataset.i)]!;
      const changed = miss?.changed === true;
      jobs.push({ module, element, slot, miss: miss !== undefined, changed });
    });
  }
  const meter = (name: string) => root.querySelector<HTMLElement>(`[data-meter="${name}"]`)!;
  return {
    root,
    clock: new SceneClock(),
    jobs,
    packets: svg.querySelector<SVGGElement>(".packets")!,
    edges: [...svg.querySelectorAll<SVGPathElement>(".edge")],
    meters: { hits: meter("hits"), built: meter("built"), keys: meter("keys") },
    phases: [...root.querySelectorAll<HTMLElement>("[data-phase]")],
  };
};

const between = (random: () => number, range: { min: number; max: number }) =>
  range.min + random() * (range.max - range.min);

/**
 * Lays the jobs out on LANES parallel lanes. A module's jobs wait until every module it imports
 * has finished, as the compiler needs their interfaces first.
 */
const planBuild = (jobs: ReadonlyArray<Job>, durationOf: (job: Job) => number): PlannedJob[] => {
  const laneFreeAt = Array.from({ length: LANES }, () => 0);
  const moduleDoneAt = new Map<string, number>();
  const planned: PlannedJob[] = [];
  for (const module of MODULES) {
    const ready = Math.max(0, ...module.deps.map((dep) => moduleDoneAt.get(dep) ?? 0));
    let moduleEnd = ready;
    for (const job of jobs.filter((candidate) => candidate.module === module)) {
      const lane = laneFreeAt.indexOf(Math.min(...laneFreeAt));
      const start = Math.max(laneFreeAt[lane]!, ready);
      const end = start + durationOf(job);
      laneFreeAt[lane] = end;
      moduleEnd = Math.max(moduleEnd, end);
      planned.push({ job, start, end });
    }
    moduleDoneAt.set(module.id, moduleEnd);
  }
  return planned;
};

const setJob = (job: Job, state: JobState) => {
  job.element.dataset.state = state;
};

const setPhase = (scene: Scene, phase: "main" | "pr") => {
  for (const item of scene.phases) {
    if (item.dataset.phase === phase) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  }
};

const showChanges = (scene: Scene, shown: boolean) => {
  for (const job of scene.jobs) {
    if (job.changed) job.element.toggleAttribute("data-changed", shown);
  }
};

const lightEdgesFrom = (scene: Scene, moduleId: string) => {
  for (const edge of scene.edges) {
    if (edge.dataset.from === moduleId) edge.setAttribute("data-on", "");
  }
};

const centreOf = (element: SVGRectElement): Point => {
  const x = Number(element.getAttribute("x")) + Number(element.getAttribute("width")) / 2;
  const y = Number(element.getAttribute("y")) + Number(element.getAttribute("height")) / 2;
  return { x, y };
};

/** Every job back to cold; with `emptyCache`, the cache's slots empty too. */
const coolDown = (scene: Scene, emptyCache: boolean) => {
  for (const job of scene.jobs) {
    setJob(job, "cold");
    if (emptyCache) delete job.slot.dataset.state;
  }
  for (const edge of scene.edges) edge.removeAttribute("data-on");
  scene.meters.hits.textContent = "0";
  scene.meters.built.textContent = "0";
  if (emptyCache) scene.meters.keys.textContent = "0";
};

/** Plays a planned build on the scene's clock: `begin` at each job's start, `finish` at its end. */
const playPlan = async (
  scene: Scene,
  plan: ReadonlyArray<PlannedJob>,
  begin: (job: Job) => void,
  finish: (job: Job) => void,
) => {
  const origin = scene.clock.now;
  const events = plan.flatMap((entry) => [
    { at: entry.start, run: () => begin(entry.job) },
    { at: entry.end, run: () => finish(entry.job) },
  ]);
  events.sort((a, b) => a.at - b.at);
  for (const event of events) {
    await scene.clock.until(origin + event.at);
    event.run();
  }
};

const countUp = (meter: HTMLElement) => {
  meter.textContent = String(Number(meter.textContent) + 1);
};

const isDone = (job: Job) => {
  const state = job.element.dataset.state;
  return state === "built" || state === "hit";
};

/** Lights a module's outgoing edges once its last job is done: its dependents may start. */
const lightFinishedModules = (scene: Scene) => {
  const lit = new Set<string>();
  return (job: Job) => {
    const moduleJobs = scene.jobs.filter((other) => other.module === job.module);
    if (lit.has(job.module.id) || !moduleJobs.every(isDone)) return;
    lit.add(job.module.id);
    lightEdgesFrom(scene, job.module.id);
  };
};

const pushToMain = async (scene: Scene) => {
  setPhase(scene, "main");
  showChanges(scene, false);
  coolDown(scene, true);
  await scene.clock.wait(COOL_DOWN_MS);
  const random = seededRandom(7);
  const plan = planBuild(scene.jobs, () => between(random, COMPILE_MS));
  const moduleFinished = lightFinishedModules(scene);
  const begin = (job: Job) => setJob(job, "compiling");
  const finish = (job: Job) => {
    setJob(job, "built");
    countUp(scene.meters.built);
    moduleFinished(job);
    // The result goes to the cache under its key; the slot fills when it lands.
    const upload = flyDot(scene.packets, centreOf(job.element), centreOf(job.slot), PACKET_MS);
    void upload.then(() => {
      job.slot.dataset.state = "stored";
      countUp(scene.meters.keys);
    });
  };
  await playPlan(scene, plan, begin, finish);
  await scene.clock.wait(PACKET_MS);
};

const pullRequest = async (scene: Scene) => {
  setPhase(scene, "pr");
  coolDown(scene, false);
  showChanges(scene, true);
  await scene.clock.wait(COOL_DOWN_MS);
  const random = seededRandom(3);
  const durationOf = (job: Job) => between(random, job.miss ? COMPILE_MS : HIT_MS);
  const plan = planBuild(scene.jobs, durationOf);
  const moduleFinished = lightFinishedModules(scene);
  const begin = (job: Job) => {
    if (job.miss) {
      setJob(job, "compiling");
      return;
    }
    // A hit: the slot answers and the result travels back to the job.
    job.slot.dataset.state = "read";
    void flyDot(scene.packets, centreOf(job.slot), centreOf(job.element), ANSWER_MS);
  };
  const finish = (job: Job) => {
    job.slot.dataset.state = "stored";
    setJob(job, job.miss ? "built" : "hit");
    countUp(job.miss ? scene.meters.built : scene.meters.hits);
    moduleFinished(job);
  };
  await playPlan(scene, plan, begin, finish);
};

const tell = async (scene: Scene) => {
  await scene.clock.wait(OPENING_HOLD_MS);
  while (true) {
    await pushToMain(scene);
    await scene.clock.wait(BETWEEN_BUILDS_MS);
    await pullRequest(scene);
    await scene.clock.wait(CLOSING_HOLD_MS);
  }
};

export const playBuildGraph = (root: HTMLElement) => {
  const scene = readScene(root);
  bindToViewport(root, scene.clock);
  void tell(scene);
};
