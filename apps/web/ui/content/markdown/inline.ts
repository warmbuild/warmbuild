import { classes, type Element, isElement, type Node, SKIPPED, textOf } from "./html-tree.ts";

export const isChrome = (element: Element) =>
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

export const inlineBlock = (element: Element, site: string) =>
  element.children
    .map((child) => inlineOf(child, site))
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
