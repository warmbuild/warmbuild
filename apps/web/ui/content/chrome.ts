// The top bar, footer and icon sprite shared by the static pages (landing and /docs/). Rendered at
// build time from `<!--topbar:PATH-->`, `<!--footer-->` and `<!--icons-->` (see render.ts), so both
// pages carry the same markup and need no script for it. site/site.ts swaps the session slot when a
// visitor is signed in, and wires the search button and the theme toggle.

import { SUPPORT_EMAIL } from "./setup.ts";

const GITHUB = "https://github.com/warmbuild/action";

const THEME_TOGGLE =
  '<button type="button" class="btn" data-variant="ghost" data-size="sm" data-icon="" data-theme-toggle aria-label="Switch theme">' +
  '<svg class="i-moon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1Z" /></svg>' +
  '<svg class="i-sun" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06M10.75 8a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0Z" /></svg>' +
  "</button>";

/** The flame drawn inline, outer and core apart, so each can flicker on its own (site.css). */
const FLAME =
  '<svg class="flame" viewBox="0 0 24 24" aria-hidden="true">' +
  '<path class="flame-outer" fill="currentColor" d="M12.3 2c1.3 3.2 5.7 5.2 5.7 9.9A6 6 0 0 1 6 12c0-2.4 1.2-4 2.6-5.1.2 1.7.9 2.8 2.1 3.3-.4-3.2.4-5.9 1.6-8.2Z" />' +
  '<path class="flame-core" d="M12.4 8.6c.7 1.8 3.1 2.9 3.1 5.4a3.4 3.4 0 0 1-6.8.1c0-1.3.6-2.2 1.4-2.8.1.9.5 1.5 1.1 1.8-.2-1.7.3-3.2 1.2-4.5Z" />' +
  "</svg>";

const LOGO = `<a class="logo" href="/" aria-label="Warmbuild home">${FLAME}<span>Warmbuild</span></a>`;

export const topbar = (path: string) => {
  const docs = path.startsWith("/docs");
  const guides = path.startsWith("/guides");
  const checkup = path.startsWith("/checkup");
  const next = path === "/" ? "" : `?next=${encodeURIComponent(path)}`;
  return (
    `<header class="top"><div class="frame top-in">${LOGO}` +
    `<nav class="top-links" aria-label="Site"><a href="/docs/"${docs ? ' aria-current="page"' : ""}>Docs</a>` +
    `<a class="top-wide" href="/guides/"${guides ? ' aria-current="page"' : ""}>Guides</a>` +
    `<a class="top-wide" href="/checkup/"${checkup ? ' aria-current="page"' : ""}>CI checkup</a>` +
    `<a class="top-wide" href="/#pricing">Pricing</a>` +
    `<a class="top-gh" href="${GITHUB}" rel="noopener">GitHub</a></nav>` +
    `<div class="top-side">` +
    `<button type="button" class="search-btn" data-search aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K">` +
    `<svg viewBox="0 0 16 16" aria-hidden="true"><use href="#i-search" /></svg><span class="search-label">Search docs</span><kbd>⌘K</kbd></button>` +
    THEME_TOGGLE +
    `<div class="nav-session" data-session><a class="btn" data-variant="primary" data-size="sm" href="/auth/github/login${next}">Sign in</a></div>` +
    `</div></div></header>`
  );
};

const col = (title: string, links: ReadonlyArray<readonly [string, string]>) =>
  `<div class="foot-col"><p class="label">${title}</p><ul>${links
    .map(([text, href]) => `<li><a href="${href}"${href.startsWith("http") ? ' rel="noopener"' : ""}>${text}</a></li>`)
    .join("")}</ul></div>`;

export const footer = () =>
  `<footer class="foot"><div class="frame">` +
  `<div class="foot-grid">` +
  `<div class="foot-brand">${LOGO}<p>A shared compilation cache for Xcode, on GitHub Actions and every Mac.</p></div>` +
  col("Product", [
    ["Shared cache", "/#cache"],
    ["Test selection", "/#selection"],
    ["Test results", "/#test-cache"],
    ["CI report", "/#report"],
    ["Crashes", "/#crashes"],
    ["Coding agents", "/#agents"],
    ["Pricing", "/#pricing"],
  ]) +
  col("Docs", [
    ["Before you start", "/docs/"],
    ["GitHub Action", "/docs/ci/"],
    ["Mac CLI", "/docs/mac/"],
    ["Coding agents", "/docs/agents/"],
    ["Security", "/docs/security/"],
  ]) +
  col("Resources", [
    ["Guides", "/guides/"],
    ["CI checkup", "/checkup/"],
    ["Dashboard", "/app/"],
    ["GitHub", GITHUB],
    ["Install script", "/install.sh"],
    ["For agents: llms.txt", "/llms.txt"],
    [SUPPORT_EMAIL, `mailto:${SUPPORT_EMAIL}`],
  ]) +
  `</div>` +
  `<div class="foot-base"><span>Warmbuild · Beta</span><span>Xcode 26 and later</span></div>` +
  `</div></footer>`;

// 16px stroked icons, one style: 1.5 stroke, round joins.
const stroke = (id: string, d: string) =>
  `<symbol id="${id}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" /></symbol>`;

export const icons = () =>
  `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>` +
  `<symbol id="flame" viewBox="0 0 24 24"><path fill="currentColor" d="M12.3 2c1.3 3.2 5.7 5.2 5.7 9.9A6 6 0 0 1 6 12c0-2.4 1.2-4 2.6-5.1.2 1.7.9 2.8 2.1 3.3-.4-3.2.4-5.9 1.6-8.2Z" /></symbol>` +
  stroke("i-search", "M7 12.25a5.25 5.25 0 1 0 0-10.5 5.25 5.25 0 0 0 0 10.5ZM14.25 14.25l-3.5-3.5") +
  stroke("i-layers", "M8 1.75 1.75 5 8 8.25 14.25 5 8 1.75ZM1.75 8 8 11.25 14.25 8M1.75 11 8 14.25 14.25 11") +
  stroke("i-target", "M8 14.25A6.25 6.25 0 1 0 8 1.75a6.25 6.25 0 0 0 0 12.5ZM8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8 8h.01") +
  stroke("i-check", "M14.25 8A6.25 6.25 0 1 1 1.75 8a6.25 6.25 0 0 1 12.5 0ZM5.5 8.25l1.75 1.75L10.75 6.5") +
  stroke("i-clock", "M8 14.25A6.25 6.25 0 1 0 8 1.75a6.25 6.25 0 0 0 0 12.5ZM8 4.5V8l2.25 1.5") +
  stroke("i-alert", "M8 1.75 1.25 13.75h13.5L8 1.75ZM8 6.25v3.25M8 11.75h.01") +
  stroke("i-shield", "M8 1.75 2.75 3.75v4c0 3.1 2.2 5.4 5.25 6.5 3.05-1.1 5.25-3.4 5.25-6.5v-4L8 1.75Z") +
  `</defs></svg>`;
