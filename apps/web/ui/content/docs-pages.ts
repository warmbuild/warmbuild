// The /docs/ pages: one list that the sidebar, the previous/next links, search, the sitemap,
// llms.txt and every link into the docs are built from. A section keeps its id on its page, so
// `/docs/<page>/#<section>` always works, and `docsUrl` turns a section id into its address.

export type DocsGroup = "Get started" | "Features" | "Reference";

export interface DocsPage {
  /** The folder under /docs/; empty for the overview at /docs/ itself. */
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly group: DocsGroup;
  /** Section ids on the page, in order. The first is what the page is about. */
  readonly sections: ReadonlyArray<string>;
}

export const DOCS_PAGES: ReadonlyArray<DocsPage> = [
  {
    slug: "",
    title: "Set up Warmbuild",
    description:
      "What Warmbuild is, what to do before you start, how it works, and where each part lives.",
    group: "Get started",
    sections: ["start", "how"],
  },
  {
    slug: "ci",
    title: "CI: the GitHub Action",
    description:
      "One step before xcodebuild on GitHub Actions, signed in with the job's OIDC token, " +
      "and a README badge for public repositories.",
    group: "Get started",
    sections: ["ci", "badge"],
  },
  {
    slug: "mac",
    title: "Mac: the CLI",
    description: "One install command, and local builds and every worktree read what CI compiled.",
    group: "Get started",
    sections: ["mac", "mac-measured"],
  },
  {
    slug: "agents",
    title: "Coding agents and MCP",
    description:
      "The skill for agents with a shell, and the read-only MCP server for agents without one.",
    group: "Get started",
    sections: ["agents", "agent-setup", "scripting", "mcp"],
  },
  {
    slug: "test-selection",
    title: "Test selection",
    description: "Pull requests run only the tests their change can reach.",
    group: "Features",
    sections: ["selection"],
  },
  {
    slug: "test-results",
    title: "Test results cache",
    description: "Test targets whose built products passed before are skipped, with that result.",
    group: "Features",
    sections: ["test-cache"],
  },
  {
    slug: "ci-report",
    title: "CI report and crashes",
    description:
      "Where each job's time went, findings with what they would save, and symbolicated crashes.",
    group: "Features",
    sections: ["report", "crashes"],
  },
  {
    slug: "release-builds",
    title: "Release and archive builds",
    description:
      "What the cache serves for xcodebuild archive and Release builds, and what it needs.",
    group: "Features",
    sections: ["archive"],
  },
  {
    slug: "cli",
    title: "CLI commands",
    description: "Every warmbuild command: what it does and the flags you will reach for.",
    group: "Reference",
    sections: ["cli", "cli-mac", "cli-team", "cli-ci", "cli-action"],
  },
  {
    slug: "security",
    title: "Security and write rules",
    description:
      "What is stored, who can read it, how runs sign in, and which runs may write to the cache.",
    group: "Reference",
    sections: ["security", "rules"],
  },
  {
    slug: "troubleshooting",
    title: "When something is off",
    description: "Few or no hits, an unreachable cache, and how to turn Warmbuild off.",
    group: "Reference",
    sections: ["trouble", "trouble-mac", "trouble-off"],
  },
  {
    slug: "changelog",
    title: "Changelog",
    description:
      "What each release of the Action and the CLI changed, and what to do when upgrading.",
    group: "Reference",
    sections: ["changelog"],
  },
  {
    slug: "case-billet",
    title: "Case note: billet",
    description: "One measured iOS app: the build step with and without the cache, hits and tests.",
    group: "Reference",
    sections: ["case-billet"],
  },
];

/**
 * Pages kept out of /llms.txt and /llms-full.txt while their figures are being checked against a
 * run; they stay on the site, and come back to the agent files once a run backs them.
 */
export const UNCONFIRMED_PAGES: ReadonlySet<string> = new Set(["case-billet"]);

/** The docs pages agents are pointed at. */
export const AGENT_DOCS_PAGES = DOCS_PAGES.filter((page) => !UNCONFIRMED_PAGES.has(page.slug));

const GROUPS: ReadonlyArray<DocsGroup> = ["Get started", "Features", "Reference"];

export const docsPath = (page: DocsPage) => (page.slug ? `/docs/${page.slug}/` : "/docs/");

export const pageOfSection = (id: string) => DOCS_PAGES.find((page) => page.sections.includes(id));

/** A section's address: the page itself for its main section, the page plus the anchor otherwise. */
export const docsUrl = (id: string) => {
  const page = pageOfSection(id);
  if (!page) throw new Error(`no docs page has the section "${id}"`);
  const path = docsPath(page);
  return page.sections[0] === id ? path : `${path}#${id}`;
};

const pageBySlug = (slug: string) => {
  const page = DOCS_PAGES.find((candidate) => candidate.slug === slug);
  if (!page) throw new Error(`no docs page "${slug}"`);
  return page;
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const tocLink = (page: DocsPage, current: DocsPage) => {
  const here = page === current ? ' aria-current="page"' : "";
  return `<a href="${docsPath(page)}"${here}>${escapeHtml(page.title)}</a>`;
};

const tocGroups = (current: DocsPage) =>
  GROUPS.map((group) => {
    const links = DOCS_PAGES.filter((page) => page.group === group)
      .map((page) => tocLink(page, current))
      .join("");
    return `<div class="toc-group"><p class="label">${group}</p>${links}</div>`;
  }).join("");

/**
 * The sidebar: every page by group, the current one marked. Narrow screens have no room for it,
 * so they get the same links folded under the current page's title instead.
 */
export const docsToc = (slug: string) => {
  const current = pageBySlug(slug);
  const groups = tocGroups(current);
  return (
    `<nav class="toc" aria-label="Docs pages">${groups}</nav>` +
    `<details class="toc-menu"><summary><span class="label">Docs</span>` +
    `${escapeHtml(current.title)}</summary>` +
    `<nav aria-label="Docs pages">${groups}</nav></details>`
  );
};

const pagerLink = (page: DocsPage | undefined, rel: "prev" | "next") => {
  if (!page) return "<span></span>";
  const label = rel === "prev" ? "Previous" : "Next";
  return (
    `<a class="pager-${rel}" rel="${rel}" href="${docsPath(page)}">` +
    `<span class="label">${label}</span><b>${escapeHtml(page.title)}</b></a>`
  );
};

/** Previous and next page, in sidebar order. */
export const docsPager = (slug: string) => {
  const index = DOCS_PAGES.indexOf(pageBySlug(slug));
  const previous = pagerLink(DOCS_PAGES[index - 1], "prev");
  const next = pagerLink(DOCS_PAGES[index + 1], "next");
  return `<nav class="pager" aria-label="Previous and next page">${previous}${next}</nav>`;
};

/** Rollup inputs: one HTML file per page; `ui` resolves a path below ui/. */
export const docsInputs = (ui: (path: string) => string): Record<string, string> =>
  Object.fromEntries(
    DOCS_PAGES.map((page) => {
      const folder = page.slug ? `docs/${page.slug}` : "docs";
      return [folder, ui(`${folder}/index.html`)];
    }),
  );
