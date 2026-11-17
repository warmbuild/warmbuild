// Build-time pieces of the landing page that come from data: the diagrams, pricing, the FAQ,
// JSON-LD, and the agent-facing text files (/llms.txt, /llms-full.txt) and sitemap.
import { buildGraphSvg, HIT_COUNT, JOB_COUNT, MISS_COUNT } from "./diagrams/build-graph.ts";
import { testGraphCounts, testGraphSvg } from "./diagrams/test-graph.ts";
import { worktreesHtml } from "./diagrams/worktrees.ts";
import { FAQ, plain } from "./faq.ts";
import { ENTERPRISE, PLANS, PRICING, PRICING_STATUS } from "./pricing.ts";
import { esc, inline } from "./render.ts";
import { ACTION_VERSION, MCP_URL, SETUP, SITE } from "./setup.ts";

export const TITLE = "Warmbuild · Shared compilation cache for Xcode";
export const DESCRIPTION =
  "Warmbuild shares Xcode 26's compilation cache between GitHub Actions and every Mac on your team, so builds reuse what earlier builds compiled. Plus test selection, cached test results and CI reports.";

/** The billet case note on /docs/#case-billet: one measured pull request, build step only. */
export const CASE = { app: "billet", coldS: 521, warmS: 212, hitRate: 97, testsRun: 34, testsTotal: 505 } as const;

/** Guides under /guides/ (written separately); keep in step with the slugs that ship. */
export const GUIDES: ReadonlyArray<readonly [title: string, slug: string]> = [
  ["Xcode 26 compilation caching on GitHub Actions", "xcode-26-compilation-caching"],
  ["Why caching DerivedData with actions/cache doesn't speed up Xcode builds", "deriveddata-actions-cache"],
  ["What macOS runner minutes cost on GitHub Actions", "macos-runner-cost"],
  ["Warm Xcode builds for coding agents", "xcode-builds-for-coding-agents"],
];

const planCard = (p: (typeof PLANS)[number]) =>
  `<li class="plan"${p.featured ? " data-featured" : ""} id="plan-${p.id}">` +
  `<h3 class="plan-name">${esc(p.name)}</h3>` +
  `<p class="plan-price"><span class="plan-fig">${esc(p.price)}</span> <span class="plan-unit">${esc(p.unit)}</span></p>` +
  `<p class="plan-sum">${esc(p.summary)}</p>` +
  `<ul class="plan-points">${p.points.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>` +
  `<a class="btn" data-variant="${p.featured ? "primary" : "secondary"}" href="${p.cta.href}">${esc(p.cta.label)}</a>` +
  `</li>`;

export const pricingHtml = () =>
  (PRICING_STATUS === "final" ? "" : `<p class="price-status"><span class="ex">Proposed</span>Rates are not final yet and may change before billing starts.</p>`) +
  `<ul class="plans">${PLANS.map(planCard).join("")}</ul>` +
  `<div class="price-foot">` +
  `<div class="price-incl"><p class="label">On every plan, unlimited</p><ul>${PRICING.included.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` +
  `<div class="price-notes">` +
  `<p><b>${esc(ENTERPRISE.name)}.</b> ${esc(ENTERPRISE.text.replace(/talk to us\.$/, ""))}<a href="${ENTERPRISE.href}" rel="noopener">Talk to us</a>.</p>` +
  `<p>${esc(PRICING.beta)}</p>` +
  `<p>${esc(PRICING.access)}</p>` +
  (PRICING.inviteCredit ? `<p>An invite link adds ${esc(PRICING.inviteCredit)} in credit.</p>` : "") +
  `<p>${esc(PRICING.runnerAnchor.text)} <a href="${PRICING.runnerAnchor.source}" rel="noopener">Source</a>.</p>` +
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
    softwareRequirements: "Xcode 26 or later",
    offers: PLANS.filter((p) => p.ldPrice !== undefined).map((p) => ({ "@type": "Offer", name: p.name, price: p.ldPrice, priceCurrency: "USD" })),
  };
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: plain(f.a) } })),
  };
  // "<" is escaped so no string in the data can close the script element.
  const json = (o: unknown) => JSON.stringify(o).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">${json(app)}</script><script type="application/ld+json">${json(faq)}</script>`;
};

const abs = (s: string) => plain(s.replace(/\]\(\//g, `](${SITE}/`));
const md = (s: string) => s.replace(/\]\(\//g, `](${SITE}/`);

const priceText = () =>
  [
    `${PRICING.headline}${PRICING_STATUS === "final" ? "" : " (Proposed rates, not final.)"}`,
    "",
    ...PLANS.map((p) => `- ${p.name}: ${p.price} ${p.unit}. ${p.summary} ${p.points.join("; ")}.`),
    `- ${ENTERPRISE.name}: ${ENTERPRISE.text}`,
    `- On every plan, unlimited: ${PRICING.included.join(", ")}.`,
    `- ${PRICING.beta}`,
    `- ${PRICING.access}`,
    ...(PRICING.inviteCredit ? [`- An invite link adds ${PRICING.inviteCredit} in credit.`] : []),
  ].join("\n");

const LINKS = `## Docs

- [Set up Warmbuild](${SITE}/docs/): the full setup on one page
- [Before you start](${SITE}/docs/#start): GitHub App, approval, Xcode version
- [CI: the GitHub Action](${SITE}/docs/#ci)
- [Mac: the CLI](${SITE}/docs/#mac)
- [Coding agents: the skill](${SITE}/docs/#agents)
- [MCP server](${SITE}/docs/#mcp): agents without a shell
- [CI report](${SITE}/docs/#report), [Test selection](${SITE}/docs/#selection), [Test results cache](${SITE}/docs/#test-cache), [Crashes](${SITE}/docs/#crashes)
- [Write rules](${SITE}/docs/#rules), [Security and privacy](${SITE}/docs/#security), [Troubleshooting](${SITE}/docs/#trouble)
- [Guides](${SITE}/guides/): ${GUIDES.map(([t, slug]) => `[${t}](${SITE}/guides/${slug}/)`).join(", ")}
- [Case note: billet](${SITE}/docs/#case-billet): one measured app
- [GitHub Action repository](https://github.com/warmbuild/action)
- [Full text for agents](${SITE}/llms-full.txt)
`;

const SUMMARY = `> Warmbuild is a shared remote compilation cache for Xcode 26 and later. It plugs into Apple's built-in compilation caching, so GitHub Actions runners and every developer's Mac reuse what earlier builds already compiled. The same GitHub Action also selects the tests a change can reach, reuses test results that already passed, and reports where CI time goes (slow type-checking, warnings, symbolicated crashes). Coding agents use it through a CLI skill or a remote MCP server.`;

export const llmsTxt = () => `# Warmbuild

${SUMMARY}

- Setup on CI: install the Warmbuild GitHub App, then add \`- uses: warmbuild/action@v1\` before \`xcodebuild\` (with \`permissions: id-token: write\`).
- Setup on a Mac: \`curl -fsSL ${SITE}/install.sh | sh\` in the repository, or \`brew install warmbuild/tap/warmbuild\` then \`warmbuild login && warmbuild start\`.
- \`xcodebuild\` commands stay unchanged. If the cache is unreachable, Xcode compiles as usual; a build never fails because of Warmbuild.
- Dashboard: ${SITE}/app/ · MCP server: ${MCP_URL}

## Pricing

${priceText()}

${LINKS}`;

export const llmsFullTxt = () => `# Warmbuild

${SUMMARY}

## How it works

- Xcode 26's compilation caching talks to a local service through \`COMPILATION_CACHE_REMOTE_SERVICE_PATH\`. Warmbuild's client is that service: it keeps a local tier on the build machine and shares results with Warmbuild's cache over HTTPS.
- On CI, the GitHub Action starts the client and exports \`XCODE_XCCONFIG_FILE\`, so every later \`xcodebuild\` in the job uses the cache with no change to its command line.
- Pushes to each repository's default branch write. Pull requests, other branches and developers' Macs only read (configurable with write rules).
- On a Mac, \`warmbuild start\` runs the cache as a LaunchAgent, gives the Xcode app the settings through launchd, and maps every git worktree of the repository, so any worktree reads what CI compiled for files it has not changed.
- Objects are addressed by the SHA-256 of their contents and checked when read; a mismatch is a miss. Each account has its own keys; nothing is shared across accounts. Entries expire after 14 days.
- If the cache is slow, unreachable, not approved or switched off, builds run as they did before.

## Measured example (one app)

billet, an iOS app with about 100k lines of Swift on GitHub-hosted runners (November 2026): the \`xcodebuild build\` step of one pull request took ${CASE.coldS} s without the cache and ${CASE.warmS} s with it, with ${CASE.hitRate}% cache hits. Test selection ran a median of ${CASE.testsRun} of ${CASE.testsTotal} unit tests per commit. One data point; other apps and runners differ. Details: ${SITE}/docs/#case-billet

## Features

- Shared compilation cache: CI and every Mac reuse compiler results from earlier builds.
- Test selection (\`select-tests: true\`): on a pull request, the Action follows the changed files to the test suites that can reach them and exports \`$WARMBUILD_ONLY_TESTING\` for \`xcodebuild test\`. Changes to the project, a package manifest or resources run everything; the default branch always runs everything, and the dashboard counts what selection missed. On a Mac: \`warmbuild tests --changed\`.
- Test-result cache (the \`warmbuild/action/test-cache\` step): after \`build-for-testing\`, each test target is keyed by the products it loads, its settings, the Simulator runtime and Xcode; a target whose key passed before is skipped and reports that earlier run's result.
- CI report: after each job, the time split by kind of work (compile, cache, asset catalogs, link, tests, waiting for the Simulator), findings with an estimated saving, slow Swift type-checking on pull requests, expressions where the compiler gave up, compile tasks that could not use the cache, and notes when Xcode, the runner image or Simulator runtime changed.
- Crashes: crash reports from tests are symbolicated on the runner; the job summary shows the exception, top frames with file and line, and the test that was running; the dashboard groups crashes by signature.
- Teams: access follows GitHub collaborator access, checked daily; invite links for people without GitHub access; a Team tab with per-developer hit rates.

## For coding agents

Agents and fresh worktrees usually start cold; with Warmbuild they read the same cache as CI.

- Skill (Claude Code): \`mkdir -p ~/.claude/skills/warmbuild && curl -fsSL https://raw.githubusercontent.com/warmbuild/action/${ACTION_VERSION}/skills/warmbuild/SKILL.md -o ~/.claude/skills/warmbuild/SKILL.md\`
- Other agents (Codex, Cursor): paste https://github.com/warmbuild/action/blob/${ACTION_VERSION}/skills/warmbuild/AGENTS-snippet.md into AGENTS.md.
- CLI commands for agents: \`warmbuild status\`, \`warmbuild builds\`, \`warmbuild report\`, \`warmbuild findings\`, \`warmbuild why-miss <target>\`, \`warmbuild tests --slow|--flaky|--failing\`, \`warmbuild insights\`; every command takes \`--json\`.
- MCP server (agents without a shell): ${MCP_URL}. Read-only tools: list_repositories, latest_ci_report, why_cache_miss, tests, pr_test_selection, build_insights. Sign-in with GitHub on first call.

## Setup

${SETUP.map((b) => `### ${b.title}\n\n${abs(b.intro)}\n\n\`\`\`\n${b.code}\n\`\`\`\n\n${b.notes.map((n) => `- ${abs(n)}`).join("\n")}`).join("\n\n")}

## Pricing

${priceText()}

## FAQ

${FAQ.map((f) => `### ${f.q}\n\n${md(f.a)}`).join("\n\n")}

${LINKS}`;

export const sitemapXml = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${SITE}/</loc></url>
  <url><loc>${SITE}/docs/</loc></url>
  <url><loc>${SITE}/guides/</loc></url>
${GUIDES.map(([, slug]) => `  <url><loc>${SITE}/guides/${slug}/</loc></url>`).join("\n")}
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

/** The measured case's figures, so the proof strip, the FAQ and llms.txt quote the same numbers. */
const renderCase = (html: string) => {
  const warmShare = (CASE.warmS / CASE.coldS).toFixed(3);
  return html
    .replaceAll("{{CASE_COLD_S}}", String(CASE.coldS))
    .replaceAll("{{CASE_WARM_S}}", String(CASE.warmS))
    .replaceAll("{{CASE_WARM_SHARE}}", warmShare)
    .replaceAll("{{CASE_HIT_RATE}}", String(CASE.hitRate))
    .replaceAll("{{CASE_TESTS_RUN}}", String(CASE.testsRun))
    .replaceAll("{{CASE_TESTS_TOTAL}}", String(CASE.testsTotal));
};

/** Replaces the landing page's data placeholders. */
export const renderLanding = (html: string) =>
  renderCase(renderDiagrams(html))
    .replace("<!--pricing-->", pricingHtml())
    .replace("<!--faq-->", faqHtml())
    .replace("<!--jsonld-->", jsonLd())
    .replaceAll("{{PRICING_HEADLINE}}", esc(PRICING.headline))
    .replaceAll("{{PRICING_SUMMARY}}", esc(PRICING.summary))
    .replaceAll("{{TITLE}}", esc(TITLE))
    .replaceAll("{{DESCRIPTION}}", esc(DESCRIPTION));
