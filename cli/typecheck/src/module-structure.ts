import { join, posix } from "node:path";
import type { ModuleStructure, SplitCandidate } from "@warmbuild/api/Modules";
import { Array as Arr, Effect } from "effect";
import { readTextIfPresent } from "@warmbuild/core/files";
import { referenceGraph } from "@warmbuild/selection/select";
import { scanSwift } from "@warmbuild/selection/swift-source";
import { targetIndex, type ReadFile, type TargetIndex } from "./targets.ts";

// Where a big module could split. A change to any file of a Swift module misses every compile job
// of it: Xcode compiles it in batches of files (or a file per job), and each job's cache key covers
// every source file of the module, the other files' declarations being part of what it
// type-checks. So a module that most pull requests touch recompiles in full on most of them. A
// part of it that could live in a package of its own would then come from the cache whenever a
// pull request changes only the rest.
//
// A part can move only together with everything it uses from the module: each candidate is a
// folder plus the module files it references, directly or not (by type name, as test selection
// links files). What the rest of the module uses from it is fine: the module imports the new
// package.

// Smaller modules compile fast enough that splitting them is not worth the advice.
export const MIN_FILES = 30;
// The advice (api/Modules.ts) ranks candidates by the pull requests they spare and shows a few;
// this many give it enough to choose from, within the report's limit of 20.
const MAX_CANDIDATES_SENT = 18;
const MAX_MODULES = 10;
const MAX_FILES_LISTED = 400;
const MAX_USERS_LISTED = 20;
// Report fields hold 300 characters.
const FIELD_CHARS = 300;
// Folders this many levels below the module's root are candidates.
const MAX_FOLDER_DEPTH = 3;
// A candidate needs at least this many files to be worth a package.
const MIN_PART_FILES = 3;
// A part that is most of the module saves little; one that is tiny is not worth a package.
const MAX_PART_SHARE = 0.6;
const MIN_PART_SHARE = 0.04;
// "Used by" names folders this deep below the root (Nooki/Room), so it says something.
const USER_FOLDER_DEPTH = 2;

const VENDORED = /(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|node_modules)\//;
const PROJECT_FILE = /(^|\/)(Package\.swift|project\.yml)$|\.xcodeproj\/project\.pbxproj$/;

const isSource = (path: string) =>
  path.endsWith(".swift") && !/(^|\/)Package(@swift-[\d.]+)?\.swift$/.test(path);
const lineCount = (text: string) => text.split("\n").length;

// The deepest directory all files share.
const commonDir = (files: ReadonlyArray<string>) => {
  if (files.length === 0) return "";
  let shared = posix.dirname(files[0]!).split("/");
  for (const file of files) {
    const parts = posix.dirname(file).split("/");
    let same = 0;
    while (same < shared.length && same < parts.length && shared[same] === parts[same]) same++;
    shared = shared.slice(0, same);
  }
  return shared.join("/");
};

// Everything reachable from `start` along `edges`, `start` included.
const closure = (start: ReadonlySet<string>, edges: ReadonlyMap<string, ReadonlySet<string>>) => {
  const seen = new Set(start);
  const queue = [...start];
  while (queue.length > 0) {
    const file = queue.pop()!;
    for (const next of edges.get(file) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
};

const relativeToRoot = (root: string, file: string) => (root ? file.slice(root.length + 1) : file);

// The folders a file is in, below the root, up to MAX_FOLDER_DEPTH levels: a/b/c/File.swift is in
// a, a/b and a/b/c.
const foldersOf = (root: string, file: string) => {
  const dirs = posix
    .dirname(relativeToRoot(root, file))
    .split("/")
    .filter((dir) => dir && dir !== ".");
  const depth = Math.min(MAX_FOLDER_DEPTH, dirs.length);
  return Array.from({ length: depth }, (_, level) => dirs.slice(0, level + 1).join("/"));
};

// Folders below the module's root with at least MIN_PART_FILES files, with their files, in the
// order the files list them first (a Map: a record would put names like "2024" first, and the
// first folder of two with the same part is the one named).
const candidateFolders = (root: string, files: ReadonlyArray<string>) => {
  const byFolder = new Map<string, Array<string>>();
  for (const file of files) {
    for (const folder of foldersOf(root, file)) {
      const members = byFolder.get(folder) ?? [];
      members.push(file);
      byFolder.set(folder, members);
    }
  }
  return [...byFolder].filter(([, members]) => members.length >= MIN_PART_FILES);
};

const userFolder = (root: string, file: string) => {
  const dirs = relativeToRoot(root, file).split("/").slice(0, -1);
  return dirs.length > 0 ? dirs.slice(0, USER_FOLDER_DEPTH).join("/") : "(top level)";
};

// ---- One module

interface Module {
  readonly target: string;
  readonly files: ReadonlyArray<string>;
}

interface ModuleFacts {
  readonly root: string;
  readonly files: ReadonlyArray<string>;
  readonly lines: ReadonlyMap<string, number>;
  readonly total: number;
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>;
}

const factsOf = (module: Module, read: ReadFile): ModuleFacts => {
  const texts = new Map(module.files.map((file) => [file, read(file) ?? ""] as const));
  const lines = new Map(module.files.map((file) => [file, lineCount(texts.get(file)!)] as const));
  const swift = new Map(module.files.map((file) => [file, scanSwift(texts.get(file)!)] as const));
  return {
    root: commonDir(module.files),
    files: module.files,
    lines,
    total: [...lines.values()].reduce((sum, count) => sum + count, 0),
    edges: referenceGraph([{ paths: module.files, swift }]),
  };
};

const linesOf = (part: ReadonlySet<string>, facts: ModuleFacts) =>
  [...part].reduce((sum, file) => sum + (facts.lines.get(file) ?? 0), 0);

const worthAPackage = (part: ReadonlySet<string>, partLines: number, total: number) =>
  partLines <= total * MAX_PART_SHARE &&
  partLines >= total * MIN_PART_SHARE &&
  part.size >= MIN_PART_FILES;

// The module's folders, outside the part, whose files use it.
const usersOf = (part: ReadonlySet<string>, facts: ModuleFacts) => {
  const usesPart = (file: string) =>
    [...(facts.edges.get(file) ?? [])].some((next) => part.has(next));
  const users = facts.files.filter((file) => !part.has(file) && usesPart(file));
  return Arr.dedupe(users.map((file) => userFolder(facts.root, file))).sort();
};

const candidateOf = (
  folder: string,
  members: ReadonlyArray<string>,
  part: ReadonlySet<string>,
  partLines: number,
  facts: ModuleFacts,
): SplitCandidate => ({
  folder: (facts.root ? `${facts.root}/${folder}` : folder).slice(0, FIELD_CHARS),
  files: [...part].sort().slice(0, MAX_FILES_LISTED),
  fileCount: part.size,
  lines: partLines,
  // Files pulled in from outside the folder because the folder uses them.
  pulledIn: [...part].filter((file) => !members.includes(file)).length,
  usedBy: usersOf(part, facts).slice(0, MAX_USERS_LISTED),
});

// Each folder's part, once: two folders that pull in the same files are the same candidate.
const candidatesOf = (facts: ModuleFacts) => {
  const seen = new Set<string>();
  const candidates: Array<SplitCandidate> = [];
  for (const [folder, members] of candidateFolders(facts.root, facts.files)) {
    const part = closure(new Set(members), facts.edges);
    const key = [...part].sort().join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    const partLines = linesOf(part, facts);
    if (!worthAPackage(part, partLines, facts.total)) continue;
    candidates.push(candidateOf(folder, members, part, partLines, facts));
  }
  return candidates;
};

const sameUsers = (a: SplitCandidate, b: SplitCandidate) =>
  a.usedBy.length === b.usedBy.length && a.usedBy.every((user, index) => user === b.usedBy[index]);

const contains = (bigger: SplitCandidate, smaller: SplitCandidate) => {
  const files = new Set(bigger.files);
  return smaller.files.every((file) => files.has(file));
};

// Biggest first; a candidate inside a bigger one with the same users adds nothing new to say.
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

// ---- The repository's modules

export interface StructureOptions {
  readonly minFiles?: number;
  // Only these targets (default: every non-test target with at least `minFiles` Swift files).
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
  return !/Tests$/.test(target) && files.length >= (options.minFiles ?? MIN_FILES);
};

// The modules worth measuring and their Swift files.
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

// `paths`: the repository's files, relative to its root; `read` gives a file's text, or null.
export const moduleStructure = (
  paths: ReadonlyArray<string>,
  read: ReadFile,
  options: StructureOptions = {},
): Array<ModuleStructure> => {
  const modules = modulesToMeasure(paths, targetIndex(paths, read), options);
  return biggestModules(modules.map((module) => structureOf(module, read)));
};

// ---- Reading a checkout

const readTexts = (root: string, files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const texts = yield* Effect.forEach(files, (file) => readTextIfPresent(join(root, file)));
    return new Map(files.map((file, index) => [file, texts[index] ?? null]));
  });

const reader = (texts: ReadonlyMap<string, string | null>): ReadFile => (path) =>
  texts.get(path) ?? null;

// The same, reading the checkout at `root`: its project files first, then the sources of only
// the modules worth measuring.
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
