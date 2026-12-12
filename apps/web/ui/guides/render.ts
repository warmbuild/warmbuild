import { benchmarksTableHtml } from "../content/benchmarks.ts";
import { GUIDE_PAGES } from "../content/guides.ts";
import { codeBlock } from "../content/render.ts";

export const guideInputs = (ui: (path: string) => string): Record<string, string> => ({
  guides: ui("guides/index.html"),
  ...Object.fromEntries(
    GUIDE_PAGES.map(({ slug }) => [`guides/${slug}`, ui(`guides/${slug}/index.html`)]),
  ),
});

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" };
const unescape = (s: string) =>
  s.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ENTITIES[e] ?? "");

const BENCHMARKS_TABLE = "<!--benchmarks:table-->";

const CODE_BLOCK = /<pre data-code="([^"]*)">\n?([\s\S]*?)\n?<\/pre>/g;

const renderCode = (_: string, name: string, body: string) =>
  codeBlock(unescape(body), unescape(name), [], `Copy: ${unescape(name)}`);

export const renderGuide = (html: string) =>
  html.replace(BENCHMARKS_TABLE, benchmarksTableHtml).replace(CODE_BLOCK, renderCode);
