// Build-time pieces of the landing page that come from data: the diagrams, pricing, the FAQ,
// JSON-LD, and the agent-facing text files (/llms.txt, /llms-full.txt) and sitemap.
import { PROMPT_PATH, promptPanelHtml } from "./agent-prompt.ts";
import { buildGraphSvg, HIT_COUNT, JOB_COUNT, MISS_COUNT } from "./diagrams/build-graph.ts";
import { testGraphCounts, testGraphSvg } from "./diagrams/test-graph.ts";
import { worktreesHtml } from "./diagrams/worktrees.ts";
import {
  BENCH_REPO,
  benchmarksHtml,
  heroProofHtml,
  benchmarksScope,
  benchmarksSummary,
  benchmarksText,
  speedupRange,
} from "./benchmarks.ts";
import { AGENT_DOCS_PAGES, DOCS_PAGES, docsPath } from "./docs-pages.ts";
import { FAQ, plain } from "./faq.ts";
import { CHECKUP_DESCRIPTION, CHECKUP_PATH, GUIDE_PAGES, guidePath } from "./guides.ts";
import { ENTERPRISE, PLANS, PRICING, PRICING_STATUS } from "./pricing.ts";
import { esc, inline } from "./render.ts";
import { savingsHtml } from "./savings.ts";
import { teamRequestHtml, teamRequestNoticesHtml } from "./team-request-form.ts";
import { ldScript } from "./seo.ts";
import { ACTION_VERSION, MCP_URL, SETUP, SITE, SUPPORT_EMAIL } from "./setup.ts";

export const TITLE = "Warmbuild · Shared compilation cache for Xcode";
export const DESCRIPTION =
  "Warmbuild shares Xcode 26's compilation cache between GitHub Actions and every Mac on your team, so builds reuse what earlier builds compiled. Plus test selection, cached test results and CI reports.";

/**
 * The billet case note on /docs/case-billet/: the hit rate of a pull request reading main, and
 * the median tests run per commit with test selection (docs/test-selection.md).
 */
export const CASE = { app: "billet", hitRate: 97, testsRun: 34, testsTotal: 505 } as const;

const planButton = (p: (typeof PLANS)[number]) =>
  `<a class="btn" data-variant="${p.featured ? "primary" : "secondary"}" href="${p.cta.href}"` +
  (p.cta.opens ? ` data-team-open aria-haspopup="dialog"` : "") +
  `>${esc(p.cta.label)}</a>`;

const planCard = (p: (typeof PLANS)[number]) =>
  `<li class="plan"${p.featured ? " data-featured" : ""} id="plan-${p.id}">` +
  `<h3 class="plan-name">${esc(p.name)}</h3>` +
  `<p class="plan-price"><span class="plan-fig">${esc(p.price)}</span> <span class="plan-unit">${esc(p.unit)}</span></p>` +
  `<p class="plan-sum">${esc(p.summary)}</p>` +
  `<ul class="plan-points">${p.points.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>` +
  planButton(p) +
  `</li>`;

export const pricingHtml = () =>
  (PRICING_STATUS === "final" ? "" : `<p class="price-status"><span class="ex">Proposed</span>Rates are not final yet and may change before billing starts.</p>`) +
  teamRequestNoticesHtml() +
  `<ul class="plans">${PLANS.map(planCard).join("")}</ul>` +
  teamRequestHtml() +
  savingsHtml() +
  `<div class="price-foot">` +
  `<div class="price-incl"><p class="label">On every plan, unlimited</p><ul>${PRICING.included.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` +
  // At most two short lines: the beta terms with access, and Enterprise.
  `<div class="price-notes">` +
  `<p>${esc(PRICING.betaShort)} ${esc(PRICING.access.replace(/:.*$/, "."))}` +
  (PRICING.inviteCredit ? ` An invite link adds ${esc(PRICING.inviteCredit)} in credit.` : "") +
  `</p>` +
  `<p>${esc(ENTERPRISE.name)} or custom terms: ` +
  `<a href="${ENTERPRISE.href}" rel="noopener">talk to us</a>.</p>` +
  `</div></div>`;

export const faqHtml = () =>
  FAQ.map((f) => `<details class="faq-item" id="${f.id}"><summary><h3>${esc(f.q)}</h3></summary><p>${inline(f.a)}</p></details>`).join("");

export const jsonLd = () => {
  const app = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Warmbuild",
    url: `${SITE}/`,
    description: DESCRIPTION,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "macOS",
    softwareRequirements: "Xcode 26 or 27; GitHub Actions or macOS",
    publisher: { "@id": `${SITE}/#organization` },
    offers: PLANS.filter((p) => p.ldPrice !== undefined).map((p) => ({ "@type": "Offer", name: p.name, price: p.ldPrice, priceCurrency: "USD" })),
  };
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: plain(f.a) } })),
  };
  const organization = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${SITE}/#organization`,
    name: "Warmbuild",
    url: `${SITE}/`,
    email: SUPPORT_EMAIL,
    sameAs: ["https://github.com/warmbuild"],
  };
  return ldScript(organization) + ldScript(app) + ldScript(faq);
};

const abs = (s: string) => plain(s.replace(/\]\(\//g, `](${SITE}/`));
const md = (s: string) => s.replace(/\]\(\//g, `](${SITE}/`);

/** How to get the Team plan while billing is closed, for /llms.txt and /llms-full.txt. */
const TEAM_REQUEST_LLMS =
  "Team plan before billing opens: request it with the form under the plans on " +
  `${SITE}/#pricing or write to ${SUPPORT_EMAIL}; we reply within one working day.`;

const priceText = () =>
  [
    `${PRICING.headline}${PRICING_STATUS === "final" ? "" : " (Proposed rates, not final.)"}`,
    "",
    ...PLANS.map((p) => `- ${p.name}: ${p.price} ${p.unit}. ${p.summary} ${p.points.join("; ").replace(/\.$/, "")}.`),
    `- ${TEAM_REQUEST_LLMS}`,
    `- ${ENTERPRISE.name}: ${ENTERPRISE.text}`,
    `- On every plan, unlimited: ${PRICING.included.join(", ")}.`,
    `- ${PRICING.beta}`,
    `- ${PRICING.access}`,
    ...(PRICING.inviteCredit ? [`- An invite link adds ${PRICING.inviteCredit} in credit.`] : []),
  ].join("\n");

// One line per page, from the same lists as the sidebar and the build inputs.
const DOCS_LINKS = AGENT_DOCS_PAGES.map(
  (page) => `- [${page.title}](${SITE}${docsPath(page)}): ${page.description}`,
);
const GUIDE_LINKS = GUIDE_PAGES.map(
  (guide) => `- [${guide.title}](${SITE}${guidePath(guide)}): ${guide.description}`,
);

const LINKS = `## Docs

${DOCS_LINKS.join("\n")}

## Guides

${GUIDE_LINKS.join("\n")}

## Tools

- [CI checkup](${SITE}${CHECKUP_PATH}): ${CHECKUP_DESCRIPTION} Agents can run the same checkup with the MCP tool \`ci_checkup\`.

## More

- [GitHub Action repository](https://github.com/warmbuild/action): the Action, its inputs and the skill for agents.
- [Full text for agents](${SITE}/llms-full.txt): every docs page and guide in one Markdown file.
- Markdown: every page under /docs/ and /guides/, and /checkup/, is also served as Markdown at its address plus \`index.md\` (for example ${SITE}/docs/ci/index.md).
`;

const SUMMARY = `> Warmbuild is a shared remote compilation cache for Xcode 26 and 27, for teams that build iOS and macOS apps on GitHub Actions and on their Macs. It plugs into Apple's built-in compilation caching, so GitHub Actions runners and every developer's Mac reuse what earlier builds already compiled. The same GitHub Action also selects the tests a change can reach, reuses test results that already passed, and reports where CI time goes (slow type-checking, warnings, symbolicated crashes). Coding agents use it through a CLI skill or a remote MCP server.`;

export const llmsTxt = () => `# Warmbuild

${SUMMARY}

To start: install the Warmbuild GitHub App from ${SITE}/app/, then add one step to the workflow. Every step is in the docs below.

To have a coding agent set it up, give it the prompt at ${SITE}${PROMPT_PATH} (the same one the landing page copies): it checks the project, adds the Action step to the existing workflows, opens a pull request, and on a Mac installs the CLI.

- Setup on CI: install the Warmbuild GitHub App, then add \`- uses: warmbuild/action@v1\` before \`xcodebuild\` (with \`permissions: id-token: write\`).
- Setup on a Mac: \`curl -fsSL ${SITE}/install.sh | sh\` in the repository, or \`brew install warmbuild/tap/warmbuild\` then \`warmbuild login && warmbuild start\`.
- For agents and scripts: \`warmbuild wait\` blocks until the cache serves builds; every command exits 0 done, 1 failed (\`status\`: off), 2 wrong command line, 124 a wait ran out; \`warmbuild status --json\` is versioned (\`schemaVersion: 1\`). Details: ${SITE}/docs/agents/#scripting
- \`xcodebuild\` commands stay unchanged. If the cache is unreachable, Xcode compiles as usual; a build never fails because of Warmbuild.
- Measured on public apps (${benchmarksScope()}; full builds where nothing changed): ${speedupRange()} faster on fresh CI runners. ${benchmarksSummary()}. Method and runs: ${BENCH_REPO} and ${SITE}/#benchmarks
- Dashboard: ${SITE}/app/ · MCP server: ${MCP_URL}
- Support: ${SUPPORT_EMAIL}

## Pricing

${priceText()}

${LINKS}`;

const setupText = () =>
  `## Setup\n\n${SETUP.map(
    (b) =>
      `### ${b.title}\n\n${abs(b.intro)}\n\n\`\`\`\n${b.code}\n\`\`\`\n\n` +
      b.notes.map((n) => `- ${abs(n)}`).join("\n"),
  ).join("\n\n")}`;

/** One level deeper for every heading outside code fences, so a page's "#" sits under "##". */
const demoteHeadings = (markdown: string) => {
  let inFence = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^(```|~~~)/.test(line)) inFence = !inFence;
      return !inFence && /^#{1,5} /.test(line) ? `#${line}` : line;
    })
    .join("\n");
};

/** A built page as Markdown, from its twin (see markdown.ts). */
export interface PageText {
  readonly path: string;
  readonly markdown: string;
}

/** The docs, then the guides, in sidebar order: the same pages a reader of the site has. */
const pagesText = (pages: ReadonlyArray<PageText>) =>
  `## Docs and guides\n\n${pages.map((page) => demoteHeadings(page.markdown.trim())).join("\n\n")}`;

/**
 * Everything an agent needs in one file. The build passes every docs page and guide as Markdown;
 * the dev server has no built pages and shows the setup steps instead.
 */
export const llmsFullTxt = (pages: ReadonlyArray<PageText> = []) => `# Warmbuild

${SUMMARY}

## How it works

- Xcode 26's compilation caching talks to a local service through \`COMPILATION_CACHE_REMOTE_SERVICE_PATH\`. Warmbuild's client is that service: it keeps a local tier on the build machine and shares results with Warmbuild's cache over HTTPS.
- On CI, the GitHub Action starts the client and exports \`XCODE_XCCONFIG_FILE\`, so every later \`xcodebuild\` in the job uses the cache with no change to its command line.
- Pushes to each repository's default branch write. Pull requests, other branches and developers' Macs only read (configurable with write rules).
- On a Mac, \`warmbuild start\` runs the cache as a LaunchAgent, gives the Xcode app the settings through launchd, and maps every git worktree of the repository, so any worktree reads what CI compiled for files it has not changed. On Xcode 26, whose Swift compiler crashes on remapped source paths, Swift files hit only at the checkout path the cache was filled from (fixed on CI runners); Xcode 27 has no such limit.
- Objects are addressed by the SHA-256 of their contents and checked when read; a mismatch is a miss. Each account has its own keys; nothing is shared across accounts. An entry is served for 7 days after it was written, and stored data is deleted after 14 days.
- If the cache is slow, unreachable, not approved or switched off, builds run as they did before.

${benchmarksText()}## Features

- Shared compilation cache: CI and every Mac reuse compiler results from earlier builds.
- Test selection (\`select-tests: true\`): on a pull request, the Action follows the changed files to the test suites that can reach them and exports \`$WARMBUILD_ONLY_TESTING\` for \`xcodebuild test\`. Changes to the project, a package manifest or resources run everything; the default branch always runs everything, and the dashboard counts what selection missed. On a Mac: \`warmbuild tests --changed\`.
- Test-result cache (the \`warmbuild/action/test-cache\` step): after \`build-for-testing\`, each test target is keyed by the products it loads, its settings, the Simulator runtime and Xcode; a target whose key passed before is skipped and reports that earlier run's result.
- CI report: after each job, the time split by kind of work (compile, cache, asset catalogs, link, tests, waiting for the Simulator), findings with an estimated saving, slow Swift type-checking on pull requests, expressions where the compiler gave up, compile tasks that could not use the cache, and notes when Xcode, the runner image or Simulator runtime changed.
- Crashes: crash reports from tests are symbolicated on the runner; the job summary shows the exception, top frames with file and line, and the test that was running; the dashboard groups crashes by signature.
- README badge for public repositories: \`[![Warmbuild](${SITE}/badge/owner/repo.svg)](${SITE}/checkup/?repo=owner/repo)\` shows the share of compile tasks served from the cache over the last 14 days. Details: ${SITE}/docs/ci/#badge
- Teams: access follows GitHub collaborator access, checked daily; invite links for people without GitHub access; a Team tab with per-developer hit rates.

## For coding agents

Agents and fresh worktrees usually start cold; with Warmbuild they read the same cache as CI.

- Skill (Claude Code): \`mkdir -p ~/.claude/skills/warmbuild && curl -fsSL https://raw.githubusercontent.com/warmbuild/action/${ACTION_VERSION}/skills/warmbuild/SKILL.md -o ~/.claude/skills/warmbuild/SKILL.md\`
- Other agents (Codex, Cursor): paste https://github.com/warmbuild/action/blob/${ACTION_VERSION}/skills/warmbuild/AGENTS-snippet.md into AGENTS.md.
- CLI commands for agents: \`warmbuild status\`, \`warmbuild builds\`, \`warmbuild report\`, \`warmbuild findings\`, \`warmbuild why-miss <target>\`, \`warmbuild tests --slow|--flaky|--failing\`, \`warmbuild insights\`; every command takes \`--json\`.
- Scripting: \`warmbuild wait [--timeout <s>]\` (0 ready, 124 not ready after the timeout, 15 minutes by default, 1 at once when off); \`start --quiet\` and \`stop --quiet\` print one line; exit codes for every command: 0 ok, 1 error (\`status\`: off), 2 wrong command line, 124 gave up waiting; \`warmbuild run\` exits with the build's code. \`warmbuild status --json\` has \`schemaVersion: 1\`: fields may be added, and a renamed, removed or changed field raises it.
- MCP server (agents without a shell): ${MCP_URL}. Read-only tools: list_repositories, latest_ci_report, why_cache_miss, tests, pr_test_selection, build_insights, and ci_checkup (any public repository, from GitHub's API). Sign-in with GitHub on first call.

${pages.length > 0 ? pagesText(pages) : setupText()}

## Pricing

${priceText()}

## FAQ

${FAQ.map((f) => `### ${f.q}\n\n${md(f.a)}`).join("\n\n")}

${LINKS}`;

export const sitemapXml = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${SITE}/</loc></url>
${DOCS_PAGES.map((page) => `  <url><loc>${SITE}${docsPath(page)}</loc></url>`).join("\n")}
  <url><loc>${SITE}/guides/</loc></url>
  <url><loc>${SITE}${CHECKUP_PATH}</loc></url>
${GUIDE_PAGES.map((guide) => `  <url><loc>${SITE}${guidePath(guide)}</loc></url>`).join("\n")}
</urlset>
`;

/** The diagrams and the counts printed next to them, so the text always matches the drawing. */
const renderDiagrams = (html: string) => {
  const tests = testGraphCounts();
  return html
    .replace("<!--diagram:build-graph-->", buildGraphSvg())
    .replace("<!--diagram:test-graph-->", testGraphSvg())
    .replace("<!--diagram:worktrees-->", worktreesHtml())
    .replaceAll("{{GRAPH_JOBS}}", String(JOB_COUNT))
    .replaceAll("{{GRAPH_HITS}}", String(HIT_COUNT))
    .replaceAll("{{GRAPH_MISSES}}", String(MISS_COUNT))
    // After the pull request: main's keys plus one new key for every job its change recompiled.
    .replaceAll("{{GRAPH_KEYS}}", String(JOB_COUNT + MISS_COUNT))
    .replaceAll("{{TG_TESTS}}", String(tests.tests))
    .replaceAll("{{TG_SELECTED}}", String(tests.selected[0]));
};

/** The case note's figures, so the proof strip and the test-selection figure quote the same numbers. */
const renderCase = (html: string) =>
  html
    .replaceAll("{{CASE_HIT_RATE}}", String(CASE.hitRate))
    .replaceAll("{{CASE_TESTS_RUN}}", String(CASE.testsRun))
    .replaceAll("{{CASE_TESTS_TOTAL}}", String(CASE.testsTotal));

/** Replaces the landing page's data placeholders. */
export const renderLanding = (html: string) =>
  renderCase(renderDiagrams(html))
    .replace("<!--pricing-->", pricingHtml())
    .replace("<!--faq-->", faqHtml())
    .replace("<!--benchmarks-->", benchmarksHtml())
    .replace("<!--hero-proof-->", heroProofHtml())
    .replace("<!--agent-prompt-->", promptPanelHtml())
    .replace("<!--jsonld-->", jsonLd())
    .replaceAll("{{PRICING_HEADLINE}}", esc(PRICING.headline))
    .replaceAll("{{PRICING_SUMMARY}}", esc(PRICING.summary))
    .replaceAll("{{TITLE}}", esc(TITLE))
    .replaceAll("{{DESCRIPTION}}", esc(DESCRIPTION));
