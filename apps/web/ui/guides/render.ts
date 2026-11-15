// Build-time helpers for the /guides/ pages (vite.config.ts): the pages as build inputs, and
// `<pre data-code="name">…</pre>` turned into the same code block the setup content uses, copy
// button included. The pre's body is HTML-escaped code, as it would be in a plain <pre>.
import { codeBlock } from "../content/render.ts";

/** One folder per guide under ui/guides/, each with an index.html. */
export const GUIDES = [
  "xcode-26-compilation-caching",
  "deriveddata-actions-cache",
  "macos-runner-cost",
  "xcode-builds-for-coding-agents",
] as const;

/** Rollup inputs: the index and one page per guide; `ui` resolves a path below ui/. */
export const guideInputs = (ui: (path: string) => string): Record<string, string> => ({
  guides: ui("guides/index.html"),
  ...Object.fromEntries(GUIDES.map((slug) => [`guides/${slug}`, ui(`guides/${slug}/index.html`)])),
});

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" };
const unescape = (s: string) => s.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ENTITIES[e] ?? "");

export const renderGuide = (html: string) =>
  html.replace(/<pre data-code="([^"]*)">\n?([\s\S]*?)\n?<\/pre>/g, (_, name: string, body: string) =>
    codeBlock(unescape(body), unescape(name), [], `Copy: ${unescape(name)}`),
  );
