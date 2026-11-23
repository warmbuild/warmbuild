// The Markdown twin of a built page (/docs/ci/index.md next to /docs/ci/index.html), for agents
// that read Markdown better than HTML. It converts the page's <main> from the HTML the site itself
// writes: headings, paragraphs, lists, tables, links, inline code and the code blocks. It is not
// a general HTML converter; anything it does not know keeps its text and loses its markup.

interface Element {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: Array<Node>;
}
type Node = Element | string;

/** Elements that never have children or a closing tag. */
const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "wbr"]);
/** Elements whose content is never text for a reader: drawings, scripts, controls. */
const SKIPPED = new Set(["svg", "script", "style", "button", "template", "noscript", "canvas"]);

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

/** A forgiving tree builder for well-formed HTML: unknown closing tags are ignored. */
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

const isElement = (node: Node): node is Element => typeof node !== "string";

const classes = (element: Element) => (element.attrs.class ?? "").split(/\s+/);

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

/** Parts of a page that are navigation or controls, not content. */
const isChrome = (element: Element) =>
  ["nav", "aside", "form"].includes(element.tag) ||
  element.attrs["aria-hidden"] === "true" ||
  classes(element).some((name) => ["toc", "toc-menu", "pager", "sr-only", "skip"].includes(name));

const absolute = (href: string, site: string) => (href.startsWith("/") ? `${site}${href}` : href);

const squash = (text: string) => text.replace(/\s+/g, " ");

type InlineRule = (element: Element, inner: () => string, site: string) => string;

const emphasis =
  (marks: string): InlineRule =>
  (_element, inner) => {
    const text = inner().trim();
    return text ? `${marks}${text}${marks}` : "";
  };

const link: InlineRule = (element, inner, site) => {
  const href = element.attrs.href;
  const text = inner().trim();
  return href && text ? `[${text}](${absolute(href, site)})` : text;
};

const image: InlineRule = (element, _inner, site) => {
  const alt = element.attrs.alt;
  return alt ? `![${alt}](${absolute(element.attrs.src ?? "", site)})` : "";
};

const codeSpan: InlineRule = (element) => `\`${textOf(element)}\``;

/** Inline elements with a Markdown form; any other keeps its text. */
const INLINE_RULES: Readonly<Record<string, InlineRule>> = {
  code: codeSpan,
  kbd: codeSpan,
  b: emphasis("**"),
  strong: emphasis("**"),
  em: emphasis("*"),
  i: emphasis("*"),
  br: () => "\n",
  a: link,
  img: image,
};

const inlineOf = (node: Node, site: string): string => {
  if (!isElement(node)) return squash(node);
  if (SKIPPED.has(node.tag) || isChrome(node)) return "";
  const inner = () => node.children.map((child) => inlineOf(child, site)).join("");
  const rule = INLINE_RULES[node.tag];
  return rule ? rule(node, inner, site) : inner();
};

const inlineBlock = (element: Element, site: string) =>
  element.children
    .map((child) => inlineOf(child, site))
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

/** The site's code block keeps one `.ln` span per line; a plain <pre> keeps its newlines. */
const codeLines = (pre: Element) => {
  const code = findFirst(pre, (element) => element.tag === "code") ?? pre;
  const lines = code.children
    .filter(isElement)
    .filter((element) => classes(element).includes("ln"));
  if (lines.length === 0) return textOf(code).replace(/^\n|\n$/g, "");
  return lines.map((line) => textOf(line).replace(/\s+$/, "")).join("\n");
};

const fence = (code: string, info: string) => {
  const ticks = code.includes("```") ? "````" : "```";
  return `${ticks}${info}\n${code}\n${ticks}`;
};

/** The info string of a fence: the file name the block shows, if any. */
const codeName = (figure: Element) => {
  const name = findFirst(figure, (element) => classes(element).includes("code-name"));
  return name ? ` title="${textOf(name).trim()}"` : "";
};

const listItems = (list: Element, site: string, depth: number) => {
  const ordered = list.tag === "ol";
  const items = list.children.filter(isElement).filter((element) => element.tag === "li");
  return items
    .map((item, index) => {
      const marker = ordered ? `${index + 1}.` : "-";
      const body = blocksOf(item, site, depth + 1).trim();
      const indent = " ".repeat(marker.length + 1);
      return `${"  ".repeat(depth)}${marker} ${body.replace(/\n(?!\n)/g, `\n${indent}`)}`;
    })
    .join("\n");
};

const tableRows = (table: Element) => {
  const rows: Array<Element> = [];
  const collect = (node: Element) => {
    for (const child of node.children.filter(isElement)) {
      if (child.tag === "tr") rows.push(child);
      else collect(child);
    }
  };
  collect(table);
  return rows;
};

const tableOf = (table: Element, site: string) => {
  const rows = tableRows(table).map((row) =>
    row.children
      .filter(isElement)
      .filter((cell) => cell.tag === "td" || cell.tag === "th")
      .map((cell) => inlineBlock(cell, site).replace(/\|/g, "\\|").replace(/\n/g, " ")),
  );
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const line = (cells: ReadonlyArray<string>) =>
    `| ${Array.from({ length: width }, (_, index) => cells[index] ?? "").join(" | ")} |`;
  const [head, ...body] = rows;
  return [line(head!), line(Array.from({ length: width }, () => "---")), ...body.map(line)].join(
    "\n",
  );
};

const HEADINGS: Readonly<Record<string, string>> = {
  h1: "#",
  h2: "##",
  h3: "###",
  h4: "####",
  h5: "#####",
  h6: "######",
};

/** Elements whose children are blocks: their Markdown is the blocks one after another. */
const CONTAINERS = new Set([
  "#root",
  "main",
  "article",
  "section",
  "div",
  "header",
  "footer",
  "figure",
  "details",
  "dl",
  "li",
  "blockquote",
]);

/** Elements that start a block of their own inside a container. */
const BLOCK_TAGS = new Set([
  "p",
  "ul",
  "ol",
  "pre",
  "table",
  "figure",
  "hr",
  "summary",
  "dt",
  "dd",
]);

const isBlockNode = (node: Node): node is Element =>
  isElement(node) && (CONTAINERS.has(node.tag) || node.tag in HEADINGS || BLOCK_TAGS.has(node.tag));

const hasTitle = (element: Element) =>
  element.children.some((child) => isElement(child) && child.tag === "h1");

/** The small eyebrow label above a page's h1 ("Get started") is decoration. */
const withoutLabels = (header: Element): Element => ({
  ...header,
  children: header.children.filter(
    (child) => !isElement(child) || !classes(child).includes("label"),
  ),
});

type BlockRule = (element: Element, site: string, depth: number) => string;

const bold: BlockRule = (element, site) => `**${inlineBlock(element, site)}**`;

const codeFigure: BlockRule = (element) => {
  const pre = findFirst(element, (child) => child.tag === "pre");
  return pre ? fence(codeLines(pre), codeName(element)) : "";
};

const quote: BlockRule = (element, site, depth) =>
  `> ${blocksOf(element, site, depth).replace(/\n/g, "\n> ")}`;

/** Blocks with a Markdown form of their own; headings, code figures and containers come first. */
const BLOCK_RULES: Readonly<Record<string, BlockRule>> = {
  pre: (element) => fence(codeLines(element), ""),
  ul: listItems,
  ol: listItems,
  table: (element, site) => tableOf(element, site),
  summary: bold,
  dt: bold,
  hr: () => "---",
  blockquote: quote,
};

const isCodeFigure = (element: Element) =>
  element.tag === "figure" && classes(element).includes("code");

const blockOf = (element: Element, site: string, depth: number): string => {
  if (SKIPPED.has(element.tag) || isChrome(element)) return "";
  const heading = HEADINGS[element.tag];
  if (heading) return `${heading} ${inlineBlock(element, site)}`;
  if (isCodeFigure(element)) return codeFigure(element, site, depth);
  const rule = BLOCK_RULES[element.tag];
  if (rule) return rule(element, site, depth);
  if (hasTitle(element)) return blocksOf(withoutLabels(element), site, depth);
  if (CONTAINERS.has(element.tag)) return blocksOf(element, site, depth);
  return inlineBlock(element, site);
};

const hasBlocks = (element: Element) => element.children.some(isBlockNode);

/** A container's children in runs: each block on its own, and inline nodes in between together. */
const runsOf = (children: ReadonlyArray<Node>) =>
  children.reduce<Array<Element | Array<Node>>>((runs, child) => {
    const last = runs.at(-1);
    if (isBlockNode(child)) runs.push(child);
    else if (Array.isArray(last)) last.push(child);
    else runs.push([child]);
    return runs;
  }, []);

const runText = (run: Element | Array<Node>, site: string, depth: number) =>
  Array.isArray(run)
    ? inlineBlock({ tag: "p", attrs: {}, children: run }, site)
    : blockOf(run, site, depth).trim();

/** A container's children as blocks; a run of text and inline elements becomes one paragraph. */
const blocksOf = (element: Element, site: string, depth: number): string => {
  if (!hasBlocks(element)) return inlineBlock(element, site);
  return runsOf(element.children)
    .map((run) => runText(run, site, depth))
    .filter(Boolean)
    .join("\n\n");
};

const metaContent = (head: Element, name: string) =>
  findFirst(head, (element) => element.tag === "meta" && element.attrs.name === name)?.attrs
    .content;

const canonicalOf = (head: Element) =>
  findFirst(head, (element) => element.tag === "link" && element.attrs.rel === "canonical")?.attrs
    .href;

/** The page's h1, else its <title>. */
const titleOf = (root: Element, head: Element) => {
  const heading = findFirst(root, (element) => element.tag === "h1");
  const title = findFirst(head, (element) => element.tag === "title");
  return textOf(heading ?? title ?? root).trim();
};

/** The body without its h1, which becomes the file's title. */
const bodyWithoutTitle = (main: Element, site: string) =>
  blocksOf(main, site, 0)
    .replace(/^# .*$/m, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/**
 * The page as Markdown: its h1, its description as a quote, the canonical URL, then <main>.
 * `site` makes root-relative links absolute, so the file reads the same wherever it is copied.
 */
export const pageMarkdown = (html: string, site: string) => {
  const root = parseHtml(html);
  const main = findFirst(root, (element) => element.tag === "main");
  if (!main) return undefined;
  const head = findFirst(root, (element) => element.tag === "head") ?? root;
  const description = metaContent(head, "description");
  const canonical = canonicalOf(head);
  const parts = [
    `# ${titleOf(main, head)}`,
    description ? `> ${description}` : "",
    canonical ? `Source: ${canonical}` : "",
    bodyWithoutTitle(main, site),
  ];
  return `${parts.filter(Boolean).join("\n\n")}\n`;
};
