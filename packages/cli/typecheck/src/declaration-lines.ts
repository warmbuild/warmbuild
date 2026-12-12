import { stripSwift } from "@warmbuild/selection/swift-source";

const lineStartsOf = (text: string) => {
  const starts = [0];
  for (const match of text.matchAll(/\n/g)) starts.push(match.index + 1);
  return starts;
};

const lineAt = (lineStarts: ReadonlyArray<number>, offset: number) => {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (lineStarts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
};

const MAX_SIGNATURE_LENGTH = 2000;

const bodyBrace = (text: string, start: number) => {
  const end = Math.min(text.length, start + MAX_SIGNATURE_LENGTH);
  for (let at = start; at < end; at++) {
    const char = text[at];
    if (char === "{") return at;
    if (char === ";" || char === "}") return -1;
    if (char === "\n" && text[at + 1] === "\n") return -1;
  }
  return -1;
};

const closingBrace = (text: string, open: number) => {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "{") depth += 1;
    if (text[at] !== "}") continue;
    depth -= 1;
    if (depth === 0) return at;
  }
  return text.length - 1;
};

export const bodyRange = (source: string, line: number, column: number): [number, number] => {
  const text = stripSwift(source);
  const lineStarts = lineStartsOf(text);
  const start = (lineStarts[line - 1] ?? text.length) + Math.max(0, column - 1);
  const open = bodyBrace(text, start);
  if (open < 0) return [line, line];
  return [line, lineAt(lineStarts, closingBrace(text, open))];
};

const declarationPattern = (identifier: string) => {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (identifier === "init" || identifier === "subscript") {
    return new RegExp(String.raw`\b${escaped}\s*[(<]`, "g");
  }
  return new RegExp(String.raw`\b(?:var|let|func|case)\s+${escaped}\b`, "g");
};

export const nthDeclaration = (source: string, name: string, line: number): number => {
  const identifier = /'([^'(]+)/.exec(name)?.[1]?.trim();
  if (!identifier) return 0;
  const before = stripSwift(source)
    .split("\n")
    .slice(0, Math.max(0, line - 1))
    .join("\n");
  return [...before.matchAll(declarationPattern(identifier))].length;
};

type LineRanges = ReadonlyArray<readonly [number, number]>;

export const overlaps = (ranges: LineRanges, from: number, to: number) =>
  ranges.some(([first, last]) => first <= to && last >= from);

const inRanges = (ranges: LineRanges, line: number) =>
  ranges.some(([first, last]) => first <= line && line <= last);

export const covered = (ranges: LineRanges, from: number, to: number) => {
  for (let line = from; line <= to; line++) {
    if (!inRanges(ranges, line)) return false;
  }
  return true;
};
