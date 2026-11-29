// What search engines, link previews and AI crawlers read from a page's <head>. Every public page
// writes its own <title>, description and canonical URL; this fills in what follows from them, so
// no page can forget it: Open Graph and Twitter cards, the link to the page's Markdown twin, and on
// /docs/ the TechArticle and BreadcrumbList JSON-LD. The dashboard is kept out of the index.
import { DOCS_PAGES, docsPath } from "./docs-pages.ts";
import { esc } from "./render.ts";
import { SITE } from "./setup.ts";

/** The shared preview image (public/og.png), at the size Open Graph recommends. */
const OG_IMAGE = { path: "/og.png", width: 1200, height: 630 } as const;
const OG_IMAGE_ALT =
  "Warmbuild: every Xcode build starts warm. A shared compilation cache for GitHub Actions and every Mac on your team.";

/** The page's address below the site, from its file below ui/: "/docs/ci/" for docs/ci/index.html. */
export const pagePath = (file: string) => {
  const below = file.split("/ui/").at(-1) ?? "";
  return `/${below.replace(/index\.html$/, "")}`;
};

/** Pages with a Markdown twin at `<path>index.md` (written by vite.config.ts). */
export const hasMarkdownTwin = (path: string) =>
  path.startsWith("/docs/") || path.startsWith("/guides/") || path === "/checkup/";

const titleOf = (html: string) => html.match(/<title>([^<]*)<\/title>/)?.[1] ?? "Warmbuild";

const metaName = (html: string, name: string) =>
  html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`))?.[1];

const has = (html: string, attr: "name" | "property", key: string) =>
  html.includes(`<meta ${attr}="${key}"`);

/** A meta tag, unless the page already sets that one itself. */
const metaTag = (html: string, attr: "name" | "property", key: string, value: string | number) =>
  has(html, attr, key) ? "" : `<meta ${attr}="${key}" content="${value}" />`;

/** The title as a preview shows it: without the " · Warmbuild" suffix the tab needs. */
const shortTitle = (title: string) => title.replace(/ · Warmbuild( docs)?$/, "");

const socialTags = (html: string, path: string) => {
  const title = shortTitle(titleOf(html));
  const description = metaName(html, "description") ?? "";
  const url = `${SITE}${path}`;
  const image = `${SITE}${OG_IMAGE.path}`;
  return [
    metaTag(html, "property", "og:type", path === "/" ? "website" : "article"),
    metaTag(html, "property", "og:site_name", "Warmbuild"),
    metaTag(html, "property", "og:title", title),
    metaTag(html, "property", "og:description", description),
    metaTag(html, "property", "og:url", url),
    metaTag(html, "property", "og:image", image),
    metaTag(html, "property", "og:image:width", OG_IMAGE.width),
    metaTag(html, "property", "og:image:height", OG_IMAGE.height),
    metaTag(html, "property", "og:image:alt", esc(OG_IMAGE_ALT)),
    metaTag(html, "name", "twitter:card", "summary_large_image"),
    metaTag(html, "name", "twitter:title", title),
    metaTag(html, "name", "twitter:description", description),
    metaTag(html, "name", "twitter:image", image),
  ].join("");
};

const markdownLink = (path: string) =>
  hasMarkdownTwin(path)
    ? `<link rel="alternate" type="text/markdown" href="${path}index.md" title="This page as Markdown" />`
    : "";

// "<" is escaped so no string in the data can close the script element.
export const ldScript = (data: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

const crumb = (position: number, name: string, path: string) => ({
  "@type": "ListItem",
  position,
  name,
  item: `${SITE}${path}`,
});

/** Home › Docs › the page, and a TechArticle for the page itself. */
const docsLd = (path: string) => {
  const page = DOCS_PAGES.find((candidate) => docsPath(candidate) === path);
  if (!page) return "";
  const trail = [crumb(1, "Warmbuild", "/"), crumb(2, "Docs", "/docs/")];
  if (page.slug) trail.push(crumb(3, page.title, path));
  const article = {
    "@type": "TechArticle",
    headline: page.title,
    description: page.description,
    url: `${SITE}${path}`,
    inLanguage: "en",
    isPartOf: { "@type": "WebSite", name: "Warmbuild", url: `${SITE}/` },
    publisher: { "@type": "Organization", name: "Warmbuild", url: `${SITE}/` },
  };
  const breadcrumbs = { "@type": "BreadcrumbList", itemListElement: trail };
  return ldScript({ "@context": "https://schema.org", "@graph": [article, breadcrumbs] });
};

const NOINDEX = '<meta name="robots" content="noindex, nofollow" />';

/** The head tags a page is missing; the dashboard only gets noindex. */
export const seoHead = (html: string, file: string) => {
  const path = pagePath(file);
  if (path.startsWith("/app/")) return NOINDEX;
  const docs = path.startsWith("/docs/") ? docsLd(path) : "";
  return socialTags(html, path) + markdownLink(path) + docs;
};
