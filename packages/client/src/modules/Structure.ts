import type { ModuleStructure, SplitCandidate } from "@warmbuild/api/Modules";
import { posix } from "node:path";
import { referenceGraph } from "../selection/Select.ts";
import { scanSwift } from "../selection/SwiftSource.ts";
import { targetIndex, type ReadFile } from "../typecheck/Targets.ts";

// Where a big module could split. A change to any file of a Swift module misses every compile job of
// it: Xcode compiles it in batches of files (or a file per job), and each job's cache key covers every
// source file of the module, the other files' declarations being part of what it type-checks. So a
// module that most pull requests touch recompiles in full on most of them. A part of it that could live in a package of its
// own would then come from the cache whenever a pull request changes only the rest.
//
// A part can move only together with everything it uses from the module: each candidate is a folder
// plus the module files it references, directly or not (by type name, as test selection links files).
// What the rest of the module uses from it is fine: the module imports the new package.

export const MIN_FILES = 30;
const MAX_CANDIDATES = 6;
const MAX_FILES_LISTED = 400;

const isSource = (p: string) => p.endsWith(".swift") && !/(^|\/)Package(@swift-[\d.]+)?\.swift$/.test(p);
const lineCount = (text: string) => text.split("\n").length;

const commonDir = (files: ReadonlyArray<string>) => {
  if (files.length === 0) return "";
  let parts = posix.dirname(files[0]!).split("/");
  for (const f of files) {
    const p = posix.dirname(f).split("/");
    let i = 0;
    while (i < parts.length && i < p.length && parts[i] === p[i]) i++;
    parts = parts.slice(0, i);
  }
  return parts.join("/");
};

const closure = (start: ReadonlySet<string>, edges: ReadonlyMap<string, ReadonlySet<string>>) => {
  const seen = new Set(start);
  const queue = [...start];
  while (queue.length) for (const n of edges.get(queue.pop()!) ?? []) if (!seen.has(n)) (seen.add(n), queue.push(n));
  return seen;
};

// Folders below the module's root, up to three levels deep, with at least three files.
const folders = (root: string, files: ReadonlyArray<string>) => {
  const out = new Map<string, Array<string>>();
  for (const f of files) {
    const rel = root ? f.slice(root.length + 1) : f;
    const dirs = posix.dirname(rel).split("/").filter((d) => d && d !== ".");
    for (let depth = 1; depth <= Math.min(3, dirs.length); depth++) {
      const key = dirs.slice(0, depth).join("/");
      out.set(key, [...(out.get(key) ?? []), f]);
    }
  }
  return [...out].filter(([, fs]) => fs.length >= 3);
};

export interface StructureOptions {
  readonly minFiles?: number;
  // Only these targets (default: every non-test target with at least `minFiles` Swift files).
  readonly targets?: ReadonlyArray<string>;
}

export const moduleStructure = (paths: ReadonlyArray<string>, read: ReadFile, o: StructureOptions = {}): Array<ModuleStructure> => {
  const index = targetIndex(paths, read);
  const byTarget = new Map<string, Array<string>>();
  for (const p of paths) {
    if (!isSource(p) || /(^|\/)(\.build|DerivedData|Pods|Carthage|SourcePackages|node_modules)\//.test(p)) continue;
    for (const t of index.targetsOf(p)) byTarget.set(t, [...(byTarget.get(t) ?? []), p]);
  }
  const out: Array<ModuleStructure> = [];
  for (const [target, files] of byTarget) {
    if (o.targets ? !o.targets.includes(target) : /Tests$/.test(target) || files.length < (o.minFiles ?? MIN_FILES)) continue;
    const texts = new Map(files.map((f) => [f, read(f) ?? ""] as const));
    const lines = new Map(files.map((f) => [f, lineCount(texts.get(f)!)] as const));
    const total = [...lines.values()].reduce((a, b) => a + b, 0);
    const swift = new Map(files.map((f) => [f, scanSwift(texts.get(f)!)] as const));
    const edges = referenceGraph([{ paths: files, swift }]);
    const root = commonDir(files);
    // A user's folder, two levels below the root (Nooki/Room), so "used by" says something.
    const rootFolder = (f: string) => {
      const rel = root ? f.slice(root.length + 1) : f;
      const dirs = rel.split("/").slice(0, -1);
      return dirs.length ? dirs.slice(0, 2).join("/") : "(top level)";
    };
    const seen = new Set<string>();
    const candidates: Array<SplitCandidate> = [];
    for (const [folder, members] of folders(root, files)) {
      const part = closure(new Set(members), edges);
      const key = [...part].sort().join("\n");
      if (seen.has(key)) continue;
      seen.add(key);
      const partLines = [...part].reduce((a, f) => a + (lines.get(f) ?? 0), 0);
      // A part that is most of the module saves little; one that is tiny is not worth a package.
      if (partLines > total * 0.6 || partLines < total * 0.04 || part.size < 3) continue;
      const users = new Set<string>();
      for (const f of files) if (!part.has(f) && [...(edges.get(f) ?? [])].some((n) => part.has(n))) users.add(rootFolder(f));
      candidates.push({
        folder: (root ? `${root}/${folder}` : folder).slice(0, 300),
        files: [...part].sort().slice(0, MAX_FILES_LISTED),
        fileCount: part.size,
        lines: partLines,
        // Files pulled in from outside the folder because the folder uses them.
        pulledIn: [...part].filter((f) => !members.includes(f)).length,
        usedBy: [...users].sort().slice(0, 20),
      });
    }
    // Biggest first; a candidate inside a bigger one with the same users adds nothing new to say.
    candidates.sort((a, b) => b.lines - a.lines);
    out.push({ target, root, fileCount: files.length, lines: total, candidates: candidates.slice(0, MAX_CANDIDATES * 3) });
  }
  return out.sort((a, b) => b.lines - a.lines).slice(0, 10);
};
