import {
  classes,
  type Element,
  findFirst,
  isElement,
  type Node,
  parseHtml,
  SKIPPED,
  textOf,
} from "./html-tree.ts";
import { inlineBlock, isChrome } from "./markdown-inline.ts";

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

const titleOf = (root: Element, head: Element) => {
  const heading = findFirst(root, (element) => element.tag === "h1");
  const title = findFirst(head, (element) => element.tag === "title");
  return textOf(heading ?? title ?? root).trim();
};

const bodyWithoutTitle = (main: Element, site: string) =>
  blocksOf(main, site, 0)
    .replace(/^# .*$/m, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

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
