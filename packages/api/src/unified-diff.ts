// A unified diff of two texts, line by line, as `git apply` and GitHub read it. For workflow files
// of a few hundred lines with a few small edits: the common head and tail are cut off first, so the
// quadratic table only covers the part that changed.

// Lines of context around each change, as `diff -u` and git print by default.
const CONTEXT_LINES = 3;

type Kind = " " | "-" | "+";

interface Line {
  readonly kind: Kind;
  readonly text: string;
  // 0-based index in the old text (context and removed) or the new one (added).
  readonly oldIndex: number;
  readonly newIndex: number;
}

interface Lines {
  readonly lines: ReadonlyArray<string>;
  // False when the text does not end in a newline, so the patch must say so.
  readonly endsWithNewline: boolean;
}

const splitLines = (text: string): Lines => {
  const endsWithNewline = text.endsWith("\n");
  const body = endsWithNewline ? text.slice(0, -1) : text;
  return {
    lines: text === "" ? [] : body.split("\n"),
    endsWithNewline: endsWithNewline || text === "",
  };
};

const commonPrefix = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
  let length = 0;
  while (length < before.length && length < after.length && before[length] === after[length]) {
    length++;
  }
  return length;
};

const commonSuffix = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  prefix: number,
) => {
  let length = 0;
  const fits = () => before.length - length > prefix && after.length - length > prefix;
  while (fits() && before[before.length - 1 - length] === after[after.length - 1 - length]) {
    length++;
  }
  return length;
};

// lengths[i][j]: the longest common subsequence of before[i..] and after[j..].
const lcsTable = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
  const lengths = Array.from({ length: before.length + 1 }, () =>
    Array.from({ length: after.length + 1 }, () => 0),
  );
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      const row = lengths[i]!;
      row[j] =
        before[i] === after[j]
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, row[j + 1]!);
    }
  }
  return lengths;
};

// The middle part's edit script, with indexes offset by the common head.
const middleLines = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  offset: number,
) => {
  const lengths = lcsTable(before, after);
  const out: Array<Line> = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    const same = i < before.length && j < after.length && before[i] === after[j];
    const remove =
      j >= after.length || (i < before.length && lengths[i + 1]![j]! >= lengths[i]![j + 1]!);
    if (same) {
      out.push({ kind: " ", text: before[i]!, oldIndex: offset + i, newIndex: offset + j });
      i++;
      j++;
    } else if (remove) {
      out.push({ kind: "-", text: before[i]!, oldIndex: offset + i, newIndex: offset + j });
      i++;
    } else {
      out.push({ kind: "+", text: after[j]!, oldIndex: offset + i, newIndex: offset + j });
      j++;
    }
  }
  return out;
};

const same = (text: string, oldIndex: number, newIndex: number): Line => ({
  kind: " ",
  text,
  oldIndex,
  newIndex,
});

const editScript = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): ReadonlyArray<Line> => {
  const prefix = commonPrefix(before, after);
  const suffix = commonSuffix(before, after, prefix);
  const head = before.slice(0, prefix).map((text, index) => same(text, index, index));
  const middle = middleLines(
    before.slice(prefix, before.length - suffix),
    after.slice(prefix, after.length - suffix),
    prefix,
  );
  const tail = before
    .slice(before.length - suffix)
    .map((text, index) =>
      same(text, before.length - suffix + index, after.length - suffix + index),
    );
  return [...head, ...middle, ...tail];
};

interface Hunk {
  readonly from: number;
  readonly to: number;
}

// Ranges of the edit script to print: each change with its context, overlapping ranges merged.
const hunkRanges = (script: ReadonlyArray<Line>): ReadonlyArray<Hunk> => {
  const ranges: Array<{ from: number; to: number }> = [];
  script.forEach((line, index) => {
    if (line.kind === " ") return;
    const from = Math.max(0, index - CONTEXT_LINES);
    const to = Math.min(script.length, index + CONTEXT_LINES + 1);
    const last = ranges.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else ranges.push({ from, to });
  });
  return ranges;
};

const NO_NEWLINE = "\\ No newline at end of file";

// A line of the hunk, with git's marker after the last line of a text that lacks its newline.
const printLine = (line: Line, before: Lines, after: Lines): ReadonlyArray<string> => {
  const lastOld =
    line.kind !== "+" && line.oldIndex === before.lines.length - 1 && !before.endsWithNewline;
  const lastNew =
    line.kind !== "-" && line.newIndex === after.lines.length - 1 && !after.endsWithNewline;
  if (line.kind === " " && lastOld !== lastNew) {
    return [
      `-${line.text}`,
      ...(lastOld ? [NO_NEWLINE] : []),
      `+${line.text}`,
      ...(lastNew ? [NO_NEWLINE] : []),
    ];
  }
  return [`${line.kind}${line.text}`, ...(lastOld || lastNew ? [NO_NEWLINE] : [])];
};

const hunkHeader = (lines: ReadonlyArray<Line>) => {
  const oldLines = lines.filter((line) => line.kind !== "+");
  const newLines = lines.filter((line) => line.kind !== "-");
  const oldStart = oldLines.length > 0 ? oldLines[0]!.oldIndex + 1 : lines[0]!.oldIndex;
  const newStart = newLines.length > 0 ? newLines[0]!.newIndex + 1 : lines[0]!.newIndex;
  return `@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`;
};

/** A `git apply`-able patch from `before` to `after` of one file; "" when they are equal. */
export const unifiedDiff = (path: string, beforeText: string, afterText: string): string => {
  if (beforeText === afterText) return "";
  const before = splitLines(beforeText);
  const after = splitLines(afterText);
  const script = editScript(before.lines, after.lines);
  const hunks = hunkRanges(script).flatMap(({ from, to }) => {
    const lines = script.slice(from, to);
    return [hunkHeader(lines), ...lines.flatMap((line) => printLine(line, before, after))];
  });
  return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...hunks, ""].join(
    "\n",
  );
};

/** The 1-based lines of `after` that `before` does not have, for marking them in a code block. */
export const addedLines = (beforeText: string, afterText: string): ReadonlyArray<number> =>
  editScript(splitLines(beforeText).lines, splitLines(afterText).lines)
    .filter((line) => line.kind === "+")
    .map((line) => line.newIndex + 1);
