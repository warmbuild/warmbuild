// ⌘K search over the docs. The index is the docs pages themselves: every section with an id, its
// heading (or the page's title when the section has none) and its text. The pages are fetched once,
// in parallel, and parsed. No server and no prebuilt index. The dialog opens complete at once: until
// the sections arrive it searches the pages' titles and descriptions, which ship with this script,
// and says it is still loading. site.ts starts the fetch ahead (on idle on docs pages, and when a
// pointer or focus reaches the search button anywhere).
import { DOCS_PAGES, docsPath, type DocsPage } from "../content/docs-pages.ts";

interface Entry {
  readonly url: string;
  readonly title: string;
  readonly text: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// A page's main section links to the page itself; the others to their anchor on it.
const urlOf = (page: DocsPage, id: string) =>
  page.sections[0] === id ? docsPath(page) : `${docsPath(page)}#${id}`;

const indexOf = (page: DocsPage, doc: Document): Array<Entry> =>
  [...doc.querySelectorAll<HTMLElement>(".prose section[id], .prose .setup-item[id]")].map((el) => {
    const heading = el.querySelector("h2, h3") ?? doc.querySelector(".prose h1");
    const title = heading?.textContent?.trim() ?? el.id;
    const text = (el.textContent ?? "").replace(title, "").replace(/\s+/g, " ").trim();
    return { url: urlOf(page, el.id), title, text };
  });

const fetchPage = (page: DocsPage) =>
  fetch(docsPath(page))
    .then((r) => r.text())
    .then((html) => indexOf(page, new DOMParser().parseFromString(html, "text/html")));

/** Every docs page as one entry, from the list this script already has: no fetch needed. */
const PAGE_ENTRIES: ReadonlyArray<Entry> = DOCS_PAGES.map((page) => ({
  url: docsPath(page),
  title: page.title,
  text: page.description,
}));

let index: Promise<Array<Entry>> | undefined;
let loaded: Array<Entry> | undefined;
// The last fetch failed: the dialog says so instead of "loading", and the next open tries again.
let failed = false;
/** Start fetching the sections; safe to call any number of times. */
export const preloadSearch = () => void load();
const load = () =>
  (index ??= Promise.all(DOCS_PAGES.map(fetchPage))
    .then((pages) => {
      failed = false;
      return (loaded = pages.flat());
    })
    .catch(() => {
      failed = true;
      index = undefined;
      return [];
    }));

// Every word must appear; the title counts more than the text, and earlier matches more than later.
const search = (entries: ReadonlyArray<Entry>, query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return entries.slice(0, 8).map((e) => ({ e, at: -1 }));
  const hits: Array<{ e: Entry; score: number; at: number }> = [];
  for (const e of entries) {
    const title = e.title.toLowerCase();
    const text = e.text.toLowerCase();
    let score = 0;
    let at = -1;
    let ok = true;
    for (const w of words) {
      const t = title.indexOf(w);
      const x = text.indexOf(w);
      if (t < 0 && x < 0) {
        ok = false;
        break;
      }
      score += t >= 0 ? 10 - Math.min(t, 9) / 3 : 2 - Math.min(x, 4000) / 4000;
      if (at < 0 && x >= 0) at = x;
    }
    if (ok) hits.push({ e, score, at });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 8);
};

// A snippet's length; text that fits is shown whole, from its start.
const SNIPPET = 140;
const snippet = (text: string, at: number) => {
  if (at < 0 || text.length <= SNIPPET) return text.slice(0, SNIPPET);
  const start = Math.max(0, at - 40);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + SNIPPET)}`;
};

let dialog: HTMLDialogElement | undefined;

const build = () => {
  const d = document.createElement("dialog");
  d.className = "search";
  d.setAttribute("aria-label", "Search the docs");
  d.innerHTML =
    `<div class="search-field"><svg viewBox="0 0 16 16" aria-hidden="true"><use href="#i-search" /></svg>` +
    `<input type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="search-results" aria-autocomplete="list" />` +
    `<kbd>Esc</kbd></div><ul class="search-results" id="search-results" role="listbox" aria-label="Results"></ul>` +
    `<p class="search-status" aria-live="polite"></p>`;
  document.body.append(d);
  const input = d.querySelector("input")!;
  const list = d.querySelector("ul")!;
  const status = d.querySelector<HTMLElement>(".search-status")!;
  let selected = 0;

  const links = () => [...list.querySelectorAll<HTMLAnchorElement>("a")];
  const select = (i: number) => {
    const all = links();
    if (!all.length) return;
    selected = (i + all.length) % all.length;
    all.forEach((a, j) => a.setAttribute("aria-selected", String(j === selected)));
    input.setAttribute("aria-activedescendant", all[selected]!.id);
    all[selected]!.scrollIntoView({ block: "nearest" });
  };
  // Renders at once from what is there: the sections when they have arrived, else the pages.
  const show = () => {
    const q = input.value;
    const entries = loaded ?? PAGE_ENTRIES;
    const hits = q.trim() ? search(entries, q) : PAGE_ENTRIES.map((e) => ({ e, at: -1 }));
    const pending = failed
      ? "The sections could not be loaded; showing pages."
      : "Loading every section; showing pages for now.";
    status.textContent = loaded || !q.trim() ? "" : pending;
    d.toggleAttribute("aria-busy", !loaded && Boolean(q.trim()));
    list.innerHTML = hits.length
      ? hits
          .map(
            ({ e, at }, i) =>
              `<li role="presentation"><a id="sr-${i}" role="option" href="${esc(e.url)}"><b>${esc(e.title)}</b><span>${esc(snippet(e.text, at))}</span></a></li>`,
          )
          .join("")
      : `<li class="search-empty">${loaded ? "No section mentions that." : "No page title matches yet."}</li>`;
    select(0);
  };
  const render = () => {
    show();
    if (!loaded) void load().then(() => d.open && show());
  };

  input.addEventListener("input", render);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      select(selected + (e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      const a = links()[selected];
      if (a) {
        e.preventDefault();
        a.click();
      }
    }
  });
  // A result on the page being read only moves it, so close the dialog too.
  list.addEventListener("click", (e) => {
    if ((e.target as Element).closest("a")) d.close();
  });
  d.addEventListener("click", (e) => e.target === d && d.close());
  d.addEventListener("close", () => {
    input.value = "";
  });
  return { d, render };
};

let ui: ReturnType<typeof build> | undefined;
export const openSearch = () => {
  ui ??= build();
  dialog = ui.d;
  if (dialog.open) return;
  ui.render();
  dialog.showModal();
};
