import { join } from "node:path";
import type { ModuleStructure, SplitCandidate } from "@warmbuild/api/ci-report/modules";
import { Array as Arr, Effect } from "effect";
import { readTextIfPresent } from "@warmbuild/core/files";
import { candidatesOf, factsOf, type Module } from "./split-candidates.ts";
import { targetIndex, type ReadFile, type TargetIndex } from "./targets.ts";

export const MIN_FILES = 30;
const MAX_CANDIDATES_SENT = 18;
const MAX_MODULES = 10;

const VENDORED = /(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|node_modules)\//;
const PROJECT_FILE = /(^|\/)(Package\.swift|project\.yml)$|\.xcodeproj\/project\.pbxproj$/;

const isSource = (path: string) =>
  path.endsWith(".swift") && !/(^|\/)Package(@swift-[\d.]+)?\.swift$/.test(path);

const sameUsers = (a: SplitCandidate, b: SplitCandidate) =>
  a.usedBy.length === b.usedBy.length && a.usedBy.every((user, index) => user === b.usedBy[index]);

const contains = (bigger: SplitCandidate, smaller: SplitCandidate) => {
  const files = new Set(bigger.files);
  return smaller.files.every((file) => files.has(file));
};

export const withoutNested = (candidates: ReadonlyArray<SplitCandidate>) => {
  const biggestFirst = [...candidates].sort((a, b) => b.lines - a.lines);
  const kept: Array<SplitCandidate> = [];
  for (const candidate of biggestFirst) {
    const nested = kept.some(
      (bigger) => sameUsers(bigger, candidate) && contains(bigger, candidate),
    );
    if (!nested) kept.push(candidate);
  }
  return kept;
};

const structureOf = (module: Module, read: ReadFile): ModuleStructure => {
  const facts = factsOf(module, read);
  return {
    target: module.target,
    root: facts.root,
    fileCount: module.files.length,
    lines: facts.total,
    candidates: withoutNested(candidatesOf(facts)).slice(0, MAX_CANDIDATES_SENT),
  };
};

export interface StructureOptions {
  readonly minFiles?: number;
  readonly targets?: ReadonlyArray<string>;
}

const sourcesByTarget = (paths: ReadonlyArray<string>, index: TargetIndex) => {
  const byTarget = new Map<string, Array<string>>();
  for (const path of paths) {
    if (!isSource(path) || VENDORED.test(path)) continue;
    for (const target of index.targetsOf(path)) {
      const files = byTarget.get(target) ?? [];
      files.push(path);
      byTarget.set(target, files);
    }
  }
  return byTarget;
};

const isMeasured = (target: string, files: ReadonlyArray<string>, options: StructureOptions) => {
  if (options.targets) return options.targets.includes(target);
  return !target.endsWith("Tests") && files.length >= (options.minFiles ?? MIN_FILES);
};

const modulesToMeasure = (
  paths: ReadonlyArray<string>,
  index: TargetIndex,
  options: StructureOptions,
): Array<Module> =>
  [...sourcesByTarget(paths, index)]
    .filter(([target, files]) => isMeasured(target, files, options))
    .map(([target, files]) => ({ target, files }));

const biggestModules = (structures: ReadonlyArray<ModuleStructure>) =>
  [...structures].sort((a, b) => b.lines - a.lines).slice(0, MAX_MODULES);

export const moduleStructure = (
  paths: ReadonlyArray<string>,
  read: ReadFile,
  options: StructureOptions = {},
): Array<ModuleStructure> => {
  const modules = modulesToMeasure(paths, targetIndex(paths, read), options);
  return biggestModules(modules.map((module) => structureOf(module, read)));
};

const readTexts = (root: string, files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const texts = yield* Effect.forEach(files, (file) => readTextIfPresent(join(root, file)));
    return new Map(files.map((file, index) => [file, texts[index] ?? null]));
  });

const reader =
  (texts: ReadonlyMap<string, string | null>): ReadFile =>
  (path) =>
    texts.get(path) ?? null;

export const readModuleStructure = Effect.fn("readModuleStructure")(function* (
  root: string,
  paths: ReadonlyArray<string>,
  options: StructureOptions = {},
) {
  const projectFiles = paths.filter((path) => PROJECT_FILE.test(path) && !VENDORED.test(path));
  const projectTexts = yield* readTexts(root, projectFiles);
  const modules = modulesToMeasure(paths, targetIndex(paths, reader(projectTexts)), options);
  const sourceTexts = yield* readTexts(root, Arr.dedupe(modules.flatMap((module) => module.files)));
  const read = reader(sourceTexts);
  return biggestModules(modules.map((module) => structureOf(module, read)));
});
