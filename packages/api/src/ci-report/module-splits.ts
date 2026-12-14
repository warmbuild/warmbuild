import type { ModuleAdvice, ModuleStructure, SplitAdvice, SplitCandidate } from "./modules.ts";

const MAX_SPLITS = 3;
// Two candidates sharing this much of the smaller one's files are the same advice twice.
const OVERLAP_SHARE = 0.6;

const rank = (advice: SplitAdvice) =>
  advice.sparedShare *
  advice.lines *
  ((advice.fileCount - advice.pulledIn) / Math.max(1, advice.fileCount));

const partFolderOf = (root: string, file: string) => {
  const relative = root && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;
  const parts = relative.split("/");
  if (parts.length > 2) return parts.slice(0, 2).join("/");
  if (parts.length === 2) return parts[0]!;
  return relative;
};

export const partFolders = (root: string, files: ReadonlyArray<string>) => {
  const counts = new Map<string, number>();
  for (const file of files) {
    const folder = partFolderOf(root, file);
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([folder, fileCount]) => ({ folder, files: fileCount }));
};

interface SplitContext {
  readonly structure: ModuleStructure;
  readonly prefix: string;
  readonly touchedModule: ReadonlyArray<ReadonlyArray<string>>;
  readonly compileMs: number | null;
}

const sparedChanges = (context: SplitContext, candidate: SplitCandidate) => {
  const part = new Set(candidate.files);
  const touchesPart = (change: ReadonlyArray<string>) => change.some((file) => part.has(file));
  const touchesRest = (change: ReadonlyArray<string>) =>
    change.some((file) => file.startsWith(context.prefix) && !part.has(file));
  const spared = context.touchedModule.filter(
    (change) => !touchesPart(change) && touchesRest(change),
  );
  return spared.length;
};

const splitSaveMs = (context: SplitContext, candidate: SplitCandidate) => {
  const { compileMs, structure } = context;
  if (compileMs === null || structure.lines <= 0) return 0;
  return Math.round(compileMs * (candidate.lines / structure.lines));
};

const splitAdvice = (context: SplitContext, candidate: SplitCandidate): SplitAdvice => {
  const spared = sparedChanges(context, candidate);
  const touchedCount = context.touchedModule.length;
  return {
    folder: candidate.folder,
    fileCount: candidate.fileCount,
    lines: candidate.lines,
    pulledIn: candidate.pulledIn,
    usedBy: candidate.usedBy,
    spared,
    sparedShare: touchedCount ? spared / touchedCount : 0,
    saveMs: splitSaveMs(context, candidate),
    files: candidate.files,
  };
};

const overlaps = (earlier: SplitAdvice, files: ReadonlySet<string>) => {
  const shared = earlier.files.filter((file) => files.has(file)).length;
  return shared >= OVERLAP_SHARE * Math.min(earlier.files.length, files.size);
};

const distinctSplits = (ranked: ReadonlyArray<SplitAdvice>) => {
  const chosen: Array<SplitAdvice> = [];
  for (const advice of ranked) {
    const files = new Set(advice.files);
    const repeatsChosen = chosen.some((earlier) => overlaps(earlier, files));
    if (repeatsChosen) continue;
    chosen.push(advice);
    if (chosen.length === MAX_SPLITS) break;
  }
  return chosen;
};

export const adviseSplits = (
  structure: ModuleStructure,
  changes: ReadonlyArray<ReadonlyArray<string>>,
  compileMs: number | null,
): ModuleAdvice => {
  const prefix = structure.root ? `${structure.root}/` : "";
  const touchedModule = changes.filter((change) =>
    change.some((file) => file.startsWith(prefix) && file.endsWith(".swift")),
  );
  const context: SplitContext = { structure, prefix, touchedModule, compileMs };
  const ranked = structure.candidates
    .map((candidate) => splitAdvice(context, candidate))
    .filter((advice) => advice.spared > 0)
    .sort((a, b) => rank(b) - rank(a));
  return {
    target: structure.target,
    root: structure.root,
    fileCount: structure.fileCount,
    lines: structure.lines,
    changes: changes.length,
    touched: touchedModule.length,
    compileMs,
    splits: distinctSplits(ranked),
  };
};
