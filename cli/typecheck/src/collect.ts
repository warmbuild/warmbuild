import { basename, join } from "node:path";
import type { BuildLog } from "@warmbuild/api/CiReport";
import type { TypecheckEntry, TypecheckRun } from "@warmbuild/api/Typecheck";
import { Array as Arr, Effect } from "effect";
import { readJsonIfPresent, readTextIfPresent, realPathIfPresent } from "@warmbuild/core/files";
import { SOURCE_ROOT } from "@warmbuild/xcode/flags";
import {
  PLAN_VERSION,
  bodyRange,
  covered,
  nthDeclaration,
  overlaps,
  TypecheckPlan,
} from "./plan.ts";

// Makes the builds' type-check entries and compiler crashes fit to leave the machine (paths
// relative to the checkout, or the bare file name), and marks the entries in code the pull request
// changed.

// Report fields hold 300 characters.
const FIELD_CHARS = 300;
const MAX_CHANGED_FILES = 500;
const MAX_PLAN_TARGETS = 200;
const MAX_SKIPPED = 50;

// The plan the main step wrote (`warmbuild typecheck plan`), when it wrote one of this version.
const readPlan = (file: string | undefined) =>
  Effect.gen(function* () {
    if (!file) return null;
    const plan = yield* readJsonIfPresent(file, TypecheckPlan);
    return plan?.version === PLAN_VERSION ? plan : null;
  });

export const relativeTo = (roots: ReadonlyArray<string>) => (path: string) => {
  for (const root of roots) {
    const prefix = root.endsWith("/") ? root : `${root}/`;
    if (path.startsWith(prefix)) return path.slice(prefix.length);
  }
  return basename(path);
};

type Sources = ReadonlyMap<string, string | null>;

const withNth = (nth: number | undefined) => (nth === undefined ? {} : { nth });

const finishEntry = (
  entry: TypecheckEntry,
  file: string,
  text: string | null,
  plan: TypecheckPlan | null,
): TypecheckEntry => {
  // A function's body and its rank among declarations of the same name need its source.
  const source = entry.kind === "function" && text ? text : undefined;
  const nth = source === undefined ? undefined : nthDeclaration(source, entry.name, entry.line);
  const changes = plan?.files[file];
  if (!changes) {
    return { ...entry, file, ...withNth(nth), ...(plan ? { changed: false } : {}) };
  }
  const [from, to] =
    source === undefined ? [entry.line, entry.line] : bodyRange(source, entry.line, entry.column);
  const changed = changes.added || overlaps(changes.ranges, from, to);
  const added = changes.added || (changed && covered(changes.ranges, from, to));
  return { ...entry, file, ...withNth(nth), changed, added };
};

const runOf = (plan: TypecheckPlan): TypecheckRun => ({
  thresholdMs: plan.thresholdMs,
  warnMs: plan.warnMs,
  targets: plan.targets.slice(0, MAX_PLAN_TARGETS).map((target) => target.slice(0, FIELD_CHARS)),
  off: plan.off?.slice(0, FIELD_CHARS) ?? null,
  base: plan.base,
  ...(plan.skipped?.length
    ? {
        skipped: plan.skipped.slice(0, MAX_SKIPPED).map((skipped) => ({
          target: skipped.target.slice(0, FIELD_CHARS),
          files: skipped.files,
        })),
      }
    : {}),
});

// The pull request's changed Swift files, for module advice.
const changedFiles = (plan: TypecheckPlan | null) => {
  if (!plan || !plan.base) return null;
  return Object.keys(plan.files)
    .slice(0, MAX_CHANGED_FILES)
    .map((file) => file.slice(0, FIELD_CHARS));
};

const readSources = (workspace: string, files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const texts = yield* Effect.forEach(files, (file) => readTextIfPresent(join(workspace, file)));
    const sources: Sources = new Map(files.map((file, index) => [file, texts[index] ?? null]));
    return sources;
  });

export interface FinishedTypecheck {
  readonly builds: Array<BuildLog>;
  readonly run: TypecheckRun | null;
  readonly changed: Array<string> | null;
}

export const finishTypecheck = Effect.fn("finishTypecheck")(function* (
  builds: ReadonlyArray<BuildLog>,
  workspace: string,
  planFile: string | undefined,
) {
  const plan = yield* readPlan(planFile);
  const realWorkspace = (yield* realPathIfPresent(workspace)) ?? workspace;
  const roots = Arr.dedupe([workspace, realWorkspace, SOURCE_ROOT, `/private${SOURCE_ROOT}`]);
  const relative = (path: string) => relativeTo(roots)(path).slice(0, FIELD_CHARS);
  const entries = builds.flatMap((build) => build.typecheck ?? []);
  const files = Arr.dedupe(entries.map((entry) => relative(entry.file)));
  const sources = yield* readSources(workspace, files);
  const finish = (entry: TypecheckEntry) => {
    const file = relative(entry.file);
    return finishEntry(entry, file, sources.get(file) ?? null, plan);
  };
  const finishBuild = (build: BuildLog): BuildLog => ({
    ...build,
    ...(build.typecheck?.length ? { typecheck: build.typecheck.map(finish) } : {}),
    ...(build.compilerCrashes?.length
      ? {
          compilerCrashes: build.compilerCrashes.map((crash) => ({
            ...crash,
            file: relative(crash.file),
          })),
        }
      : {}),
  });
  const finished: FinishedTypecheck = {
    builds: builds.map(finishBuild),
    changed: changedFiles(plan),
    run: plan ? runOf(plan) : null,
  };
  return finished;
});
