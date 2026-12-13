export interface Element {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: Array<Node>;
}
export type Node = Element | string;

const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "wbr"]);
export const SKIPPED = new Set([
  "svg",
  "script",
  "style",
  "button",
  "template",
  "noscript",
  "canvas",
]);

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  rarr: "→",
  times: "×",
};

const decodeEntity = (entity: string, name: string) => {
  if (name.startsWith("#x")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
  if (name.startsWith("#")) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
  return ENTITIES[name] ?? entity;
};

export const decode = (text: string) => text.replace(/&(#x?[\da-f]+|\w+);/gi, decodeEntity);

const parseAttrs = (source: string) => {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attrs[match[1]!.toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
};

const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+|</g;

const closeTo = (stack: Array<Element>, tag: string) => {
  const index = stack.map((element) => element.tag).lastIndexOf(tag);
  if (index > 0) stack.length = index;
};

const openElement = (stack: Array<Element>, tag: string, attrSource: string) => {
  const element: Element = { tag, attrs: parseAttrs(attrSource), children: [] };
  stack.at(-1)!.children.push(element);
  const selfClosing = attrSource.trimEnd().endsWith("/");
  if (!VOID.has(tag) && !selfClosing) stack.push(element);
};

export const parseHtml = (html: string): Element => {
  const root: Element = { tag: "#root", attrs: {}, children: [] };
  const stack: Array<Element> = [root];
  for (const match of html.matchAll(TOKEN)) {
    const [token, closing, rawTag, attrSource] = match;
    if (token.startsWith("<!--")) continue;
    if (rawTag === undefined) {
      stack.at(-1)!.children.push(decode(token));
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (closing) closeTo(stack, tag);
    else openElement(stack, tag, attrSource ?? "");
  }
  return root;
};

export const isElement = (node: Node): node is Element => typeof node !== "string";

export const classes = (element: Element) => (element.attrs.class ?? "").split(/\s+/);

export const findFirst = (
  node: Element,
  test: (element: Element) => boolean,
): Element | undefined => {
  for (const child of node.children.filter(isElement)) {
    if (test(child)) return child;
    const found = findFirst(child, test);
    if (found) return found;
  }
  return undefined;
};

export const textOf = (node: Node): string =>
  isElement(node) ? (SKIPPED.has(node.tag) ? "" : node.children.map(textOf).join("")) : node;
