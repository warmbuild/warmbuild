import { posix } from "node:path";
import type { SplitCandidate } from "@warmbuild/api/ci-report/modules";
import { Array as Arr } from "effect";
import { referenceGraph } from "@warmbuild/selection/reference-graph";
import { scanSwift } from "@warmbuild/selection/swift-source";
import type { ReadFile } from "./targets.ts";

const MAX_FILES_LISTED = 400;
const MAX_USERS_LISTED = 20;
const FIELD_CHARS = 300;
const MAX_FOLDER_DEPTH = 3;
const MIN_PART_FILES = 3;
const MAX_PART_SHARE = 0.6;
const MIN_PART_SHARE = 0.04;
const USER_FOLDER_DEPTH = 2;

const lineCount = (text: string) => text.split("\n").length;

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

const foldersOf = (root: string, file: string) => {
  const dirs = posix
    .dirname(relativeToRoot(root, file))
    .split("/")
    .filter((dir) => dir && dir !== ".");
  const depth = Math.min(MAX_FOLDER_DEPTH, dirs.length);
  return Array.from({ length: depth }, (_, level) => dirs.slice(0, level + 1).join("/"));
};

// A Map, not a record: a record would put names like "2024" first, and of two folders with the
// same part the first one listed is the one named.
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

export interface Module {
  readonly target: string;
  readonly files: ReadonlyArray<string>;
}

export interface ModuleFacts {
  readonly root: string;
  readonly files: ReadonlyArray<string>;
  readonly lines: ReadonlyMap<string, number>;
  readonly total: number;
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>;
}

export const factsOf = (module: Module, read: ReadFile): ModuleFacts => {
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
  pulledIn: [...part].filter((file) => !members.includes(file)).length,
  usedBy: usersOf(part, facts).slice(0, MAX_USERS_LISTED),
});

export const candidatesOf = (facts: ModuleFacts) => {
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
