// Plays the hero's compile-job graph (content/diagrams/build-graph.ts draws it).
//
// A push to main has already filled the cache. Looped, a pull request that changed two files in
// Cart builds on it: jobs run in parallel lanes, a module only after the modules it imports. Each
// job asks the cache for its key; 116 answers come back, the 4 jobs the change reached miss,
// compile and write their results under new keys.
// The graph never empties: every job keeps its last colour until its turn comes, so the first
// screen stays composed while the build replays.
import {
  JOB_COUNT,
  MISSES,
  MODULES,
  type GraphModule,
} from "../content/diagrams/build-graph.ts";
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
/** The static frame shows a finished build: let it be read before anything moves. */
const OPENING_HOLD_MS = 2400;
const CLOSING_HOLD_MS = 3200;

type JobState = "asking" | "compiling" | "built" | "hit";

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
  readonly meters: Record<"hits" | "built" | "keys", HTMLElement>;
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
    meters: { hits: meter("hits"), built: meter("built"), keys: meter("keys") },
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

const centreOf = (element: SVGRectElement): Point => {
  const x = Number(element.getAttribute("x")) + Number(element.getAttribute("width")) / 2;
  const y = Number(element.getAttribute("y")) + Number(element.getAttribute("height")) / 2;
  return { x, y };
};

const countUp = (meter: HTMLElement) => {
  meter.textContent = String(Number(meter.textContent) + 1);
};

/** The meters count this build from zero; the cache already holds every key from main. */
const resetMeters = (scene: Scene) => {
  scene.meters.hits.textContent = "0";
  scene.meters.built.textContent = "0";
  scene.meters.keys.textContent = String(JOB_COUNT);
};

/** A hit: the slot answers, and the result travels back to the job. */
const fetchFromCache = (job: Job, scene: Scene) => {
  setJob(job, "asking");
  job.slot.dataset.state = "read";
  void flyDot(scene.packets, centreOf(job.slot), centreOf(job.element), ANSWER_MS);
};

/** A miss compiled: its result goes to the cache under a new key. */
const uploadResult = (job: Job, scene: Scene) => {
  const upload = flyDot(scene.packets, centreOf(job.element), centreOf(job.slot), PACKET_MS);
  void upload.then(() => {
    job.slot.dataset.state = "read";
    countUp(scene.meters.keys);
  });
};

const pullRequest = async (scene: Scene, random: () => number) => {
  resetMeters(scene);
  const durationOf = (job: Job) => between(random, job.miss ? COMPILE_MS : HIT_MS);
  const plan = planBuild(scene.jobs, durationOf);
  const begin = (job: Job) => {
    if (job.miss) setJob(job, "compiling");
    else fetchFromCache(job, scene);
  };
  const finish = (job: Job) => {
    job.slot.dataset.state = "stored";
    setJob(job, job.miss ? "built" : "hit");
    countUp(job.miss ? scene.meters.built : scene.meters.hits);
    if (job.miss) uploadResult(job, scene);
  };
  await playPlan(scene, plan, begin, finish);
  await scene.clock.wait(PACKET_MS);
  settleSlots(scene);
};

/** Once the uploads have landed, every slot shows as stored again. */
const settleSlots = (scene: Scene) => {
  for (const job of scene.jobs) job.slot.dataset.state = "stored";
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

const tell = async (scene: Scene) => {
  // One seeded stream for every round, so each replay's timing differs a little.
  const random = seededRandom(3);
  await scene.clock.wait(OPENING_HOLD_MS);
  while (true) {
    await pullRequest(scene, random);
    await scene.clock.wait(CLOSING_HOLD_MS);
  }
};

export const playBuildGraph = (root: HTMLElement) => {
  const scene = readScene(root);
  bindToViewport(root, scene.clock);
  void tell(scene);
};
