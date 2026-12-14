import { Array as Arr, Clock, Effect, Order, Schema } from "effect";
import { readJsonIfPresent } from "@warmbuild/core/files";
import { projectsOf, worktreesOf } from "@warmbuild/xcode/worktrees";
import type { DevPaths } from "../dev.ts";
import { readRepos } from "./repos.ts";
import { writeState } from "../state-file.ts";

export interface Linked {
  readonly repositories: ReadonlyArray<string>;
  readonly worktrees: ReadonlyArray<string>;
  readonly projects: ReadonlyMap<string, string>;
  readonly conflicts: ReadonlyArray<string>;
  readonly unmappable: ReadonlyArray<string>;
}

export type ProjectScans = Map<
  string,
  { readonly at: number; readonly projects: ReadonlyMap<string, string> }
>;

const PROJECT_SCAN_MAX_AGE_MS = 5 * 60_000;

const scannedProjects = Effect.fnUntraced(function* (
  scans: ProjectScans,
  worktree: string,
  now: number,
  maxAgeMs: number,
) {
  const cached = scans.get(worktree);
  if (cached && now - cached.at <= maxAgeMs) return cached.projects;
  const projects = yield* projectsOf(worktree);
  scans.set(worktree, { at: now, projects });
  return projects;
});

const projectPlaces = Effect.fnUntraced(function* (
  scans: ProjectScans,
  worktree: string,
  now: number,
  maxAgeMs: number,
) {
  const projects = yield* scannedProjects(scans, worktree, now, maxAgeMs);
  return [...projects].map(([name, dir]): ProjectPlace => ({ name, dir }));
});

interface ProjectPlace {
  readonly name: string;
  readonly dir: string;
}

type Placement =
  | { readonly kind: "mapped"; readonly name: string; readonly dir: string }
  | { readonly kind: "conflict"; readonly name: string };

const byCountDescending = Order.flip(
  Order.mapInput(Order.Number, (entry: readonly [string, number]) => entry[1]),
);

const placementOf = (name: string, places: ReadonlyArray<ProjectPlace>): Placement => {
  const counts = Arr.groupBy(places, (place) => place.dir);
  const ranked = Arr.sort(
    Object.entries(counts).map(([dir, same]) => [dir, same.length] as const),
    byCountDescending,
  );
  const [first, second] = ranked;
  if (second && first![1] === second[1]) return { kind: "conflict", name };
  return { kind: "mapped", name, dir: first![0] };
};

export const placeProjects = (places: ReadonlyArray<ProjectPlace>) => {
  const byName = Arr.groupBy(places, (place) => place.name);
  const names = Arr.sort(Object.keys(byName), Order.String);
  const placements = names.map((name) => placementOf(name, byName[name]!));
  const projects = new Map<string, string>();
  for (const placement of placements) {
    if (placement.kind === "mapped") projects.set(placement.name, placement.dir);
  }
  const conflicts = placements.filter((placement) => placement.kind === "conflict");
  return { projects, conflicts: conflicts.map((placement) => placement.name) };
};

const forgetGoneWorktrees = (scans: ProjectScans, worktrees: ReadonlyArray<string>) => {
  for (const worktree of scans.keys()) {
    if (!worktrees.includes(worktree)) scans.delete(worktree);
  }
};

const LinkedFile = Schema.Struct({
  repositories: Schema.Array(Schema.String),
  worktrees: Schema.Array(Schema.String),
  projects: Schema.Record(Schema.String, Schema.String),
  conflicts: Schema.Array(Schema.String),
  unmappable: Schema.Array(Schema.String),
});

export const writeLinked = (paths: DevPaths, linked: Linked) => {
  const file = { ...linked, projects: Object.fromEntries(linked.projects) };
  return writeState(paths.linked, JSON.stringify(file));
};

const readLinked = Effect.fn("readLinked")(function* (paths: DevPaths) {
  const file = yield* readJsonIfPresent(paths.linked, LinkedFile);
  if (file === undefined) return undefined;
  const linked: Linked = { ...file, projects: new Map(Object.entries(file.projects)) };
  return linked;
});

export const linkedWorktrees = Effect.fn("linkedWorktrees")(function* (
  paths: DevPaths,
  daemonRuns: boolean,
) {
  const saved = daemonRuns ? yield* readLinked(paths) : undefined;
  if (saved !== undefined) return saved;
  return yield* scanLinked(paths);
});

export const scanLinked = Effect.fn("scanLinked")(function* (
  paths: DevPaths,
  scans: ProjectScans = new Map(),
  maxAgeMs: number = PROJECT_SCAN_MAX_AGE_MS,
) {
  const now = yield* Clock.currentTimeMillis;
  const repos = yield* readRepos(paths);
  const worktreesByRepo = yield* Effect.forEach(repos, worktreesOf);
  const worktrees = worktreesByRepo.flat();
  const places = yield* Effect.forEach(worktrees, (worktree) =>
    projectPlaces(scans, worktree, now, maxAgeMs),
  );
  forgetGoneWorktrees(scans, worktrees);
  const { projects, conflicts } = placeProjects(places.flat());
  const linked: Linked = {
    repositories: repos,
    worktrees,
    projects,
    conflicts,
    unmappable: worktrees.filter((worktree) => /\s/.test(worktree)),
  };
  return linked;
});

const ProjectsFile = Schema.Record(Schema.String, Schema.String);

export const readProjects = Effect.fn("readProjects")(function* (paths: DevPaths) {
  const projects = yield* readJsonIfPresent(paths.projects, ProjectsFile);
  return new Map(Object.entries(projects ?? {}));
});
