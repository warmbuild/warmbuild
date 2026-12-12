import type { Node } from "yaml";

export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly sameEditKey?: string;
}

export const lineStartOf = (text: string, offset: number) => text.lastIndexOf("\n", offset - 1) + 1;
export const columnOf = (text: string, offset: number) => offset - lineStartOf(text, offset);
export const spaces = (count: number) => " ".repeat(count);
export const startOf = (node: Node) => node.range?.[0] ?? 0;
export const endOf = (node: Node) => node.range?.[1] ?? 0;

export const afterLastLine = (text: string, end: number) => {
  let last = end;
  while (last > 0 && /\s/.test(text[last - 1]!)) last--;
  const newline = text.indexOf("\n", last);
  return newline === -1 ? text.length : newline + 1;
};

export const insertLines = (
  text: string,
  offset: number,
  lines: ReadonlyArray<string>,
  sameEditKey?: string,
): Edit => {
  const atEndWithoutNewline = offset === text.length && text.length > 0 && !text.endsWith("\n");
  const body = atEndWithoutNewline ? `\n${lines.join("\n")}` : `${lines.join("\n")}\n`;
  const keyed = sameEditKey === undefined ? {} : { sameEditKey };
  return { start: offset, end: offset, text: body, ...keyed };
};

export const itemColumns = (text: string, item: Node) => {
  const content = startOf(item);
  const lineStart = lineStartOf(text, content);
  const dash = text.lastIndexOf("-", content);
  const onSameLine = dash >= lineStart;
  return {
    dash: onSameLine ? dash - lineStart : columnOf(text, content) - 2,
    content: columnOf(text, content),
  };
};

const isFirstWithItsKey = (edit: Edit, index: number, edits: ReadonlyArray<Edit>) =>
  edit.sameEditKey === undefined ||
  edits.findIndex((other) => other.sameEditKey === edit.sameEditKey) === index;

export const applyEdits = (text: string, edits: ReadonlyArray<Edit>): string => {
  const unique = edits.filter(isFirstWithItsKey);
  // From the end, so earlier offsets stay valid; at one offset, in the order the jobs come.
  const ordered = unique
    .map((edit, index) => ({ edit, index }))
    .toSorted((a, b) => b.edit.start - a.edit.start || b.index - a.index);
  return ordered.reduce(
    (result, { edit }) => result.slice(0, edit.start) + edit.text + result.slice(edit.end),
    text,
  );
};
