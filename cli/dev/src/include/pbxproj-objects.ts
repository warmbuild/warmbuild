export interface PbxObject {
  readonly open: number;
  readonly close: number;
  readonly body: string;
}

const closingBrace = (text: string, open: number) => {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === "{") depth += 1;
    if (text[index] === "}") depth -= 1;
    if (text[index] === "}" && depth === 0) return index;
  }
  return undefined;
};

export const pbxObject = (text: string, id: string): PbxObject | undefined => {
  const start = new RegExp(`\\n\\s*${id}(?: /\\*[^*]*\\*/)? = \\{`).exec(text);
  if (!start) return undefined;
  const open = start.index + start[0].length;
  const close = closingBrace(text, open - 1);
  return close === undefined ? undefined : { open, close, body: text.slice(open, close) };
};
