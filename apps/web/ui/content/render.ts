// Renders the setup content into static HTML with the primitives' classes (CodeBlock, Text), for the
// landing page and /docs/. Runs at build time from vite.config.ts; the pages need no script for it.
import { MACOS_PRICES } from "@warmbuild/api/ci-checkup";
import { footer, icons, topbar } from "./chrome.ts";
import { docsPager, docsToc } from "./docs-pages.ts";
import { ACTION_VERSION, MCP_URL, SETUP, SITE, SUPPORT_EMAIL, type SetupBlock } from "./setup.ts";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** `code`, [text](url) and nothing else. */
export const inline = (s: string) =>
  esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text: string, url: string) => {
      const external = /^https?:/.test(url);
      return `<a href="${url}"${external ? ' rel="noopener"' : ""}>${text}</a>`;
    });

const COPY_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 5.5V3.25c0-.97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5M3.25 5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-1.75v-5.5c0-.97.78-1.75 1.75-1.75Z"/></svg>';

// Same highlighting as the React CodeBlock: YAML keys muted, comments subtle.
const highlight = (line: string) => {
  const hash = line.search(/(^|\s)#/);
  const body = hash >= 0 ? line.slice(0, hash) : line;
  const tail = hash >= 0 ? `<span class="c">${esc(line.slice(hash))}</span>` : "";
  const m = body.match(/^(\s*-?\s*)([\w.-]+)(:)(.*)$/);
  if (!m) return esc(body) + tail;
  return `${esc(m[1]!)}<span class="k">${esc(m[2]!)}</span>${m[3]}${esc(m[4]!)}${tail}`;
};

/** The static twin of the React CodeBlock; `[data-copy]` buttons are wired by a few lines of script. */
export const codeBlock = (code: string, name: string, added: ReadonlyArray<number> = [], label = "Copy code") =>
  `<figure class="code"><div class="code-bar"><span class="code-name">${esc(name)}</span>` +
  `<button type="button" class="btn" data-variant="ghost" data-size="sm" data-icon="" data-copy="${esc(code)}" aria-label="${esc(label)}" title="${esc(label)}">${COPY_ICON}</button></div>` +
  `<pre tabindex="0" aria-label="${esc(name)}"><code>${code
    .split("\n")
    .map((l, i) => `<span class="ln"${added.includes(i + 1) ? " data-add" : ""}>${highlight(l) || " "}</span>`)
    .join("")}</code></pre></figure>`;

// "none" leaves the title out, on a docs page whose h1 already says it.
const title = (b: SetupBlock, heading: "h2" | "h3" | "none") =>
  heading === "none" ? "" : `<${heading} class="setup-title">${esc(b.title)}</${heading}>`;

const block = (b: SetupBlock, heading: "h2" | "h3" | "none") =>
  `<div class="setup-item" id="${b.id}">` +
  `<div class="setup-text">${title(b, heading)}` +
  `<p class="text" data-size="md" data-tone="muted">${inline(b.intro)}</p>` +
  `<ul class="setup-notes">${b.notes.map((n) => `<li class="text" data-size="sm">${inline(n)}</li>`).join("")}</ul></div>` +
  codeBlock(b.code, b.file, b.added, `Copy: ${b.title}`) +
  `</div>`;

const setupBlock = (id: string, untitled: boolean) => {
  const found = SETUP.find((b) => b.id === id);
  if (!found) throw new Error(`no setup block "${id}"`);
  return block(found, untitled ? "none" : "h2");
};

/**
 * Replaces `<!--setup-->` (every block, h3 titles), `<!--setup:docs:ID-->` (one block, h2 title;
 * `:untitled` without one), the docs sidebar and pager, and the shared chrome.
 */
export const renderSetup = (html: string) =>
  html
    .replace(/<!--topbar:([^>]*?)-->/, (_, path: string) => topbar(path))
    .replace(/<!--docs-toc:([\w-]*)-->/, (_, slug: string) => docsToc(slug))
    .replace(/<!--docs-pager:([\w-]*)-->/, (_, slug: string) => docsPager(slug))
    .replace(/<!--setup:docs:([\w-]+)(:untitled)?-->/g, (_, id: string, untitled?: string) =>
      setupBlock(id, untitled !== undefined),
    )
    .replace("<!--footer-->", footer())
    .replace("<!--icons-->", icons())
    .replace("<!--setup-->", SETUP.map((b) => block(b, "h3")).join(""))
    .replaceAll("{{ACTION_VERSION}}", ACTION_VERSION)
    .replaceAll("{{MCP_URL}}", MCP_URL)
    .replaceAll("{{SITE}}", SITE)
    .replaceAll("{{SUPPORT_EMAIL}}", SUPPORT_EMAIL)
    // GitHub's macOS prices, as the CI checkup computes with them (ui/checkup/).
    .replaceAll("{{MACOS_PRICE_STANDARD}}", String(MACOS_PRICES.standard))
    .replaceAll("{{MACOS_PRICE_LARGE}}", String(MACOS_PRICES.large))
    .replaceAll("{{MACOS_PRICE_XLARGE}}", String(MACOS_PRICES.xlarge));
