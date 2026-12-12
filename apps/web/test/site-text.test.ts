// The text that agents and crawlers read: Markdown twins, head tags, robots and llms.txt.
import { describe, expect, it } from "vitest";
import { BENCHMARKS, benchmarksText } from "../ui/content/benchmarks.ts";
import {
  MAC_BUILD,
  type MacTaskWork,
  macBuildText,
  macTasksText,
  macWorkRatio,
} from "../ui/content/mac-benchmark.ts";
import { macMeasuredHtml } from "../ui/content/mac-build.ts";
import { llmsFullTxt, llmsTxt, renderLanding, sitemapXml } from "../ui/content/landing.ts";
import { raceHtml } from "../ui/content/race.ts";
import { scoreboardHtml } from "../ui/content/scoreboard.ts";
import landing from "../ui/index.html?raw";
import { pageMarkdown } from "../ui/content/markdown.ts";
import { seoHead } from "../ui/content/seo.ts";
import guide from "../ui/guides/fresh-runner-twice-as-fast/index.html?raw";
import { renderGuide } from "../ui/guides/render.ts";

const SITE = "https://warmbuild.dev";

const PAGE = `<!doctype html><html><head><title>CI: the GitHub Action · Warmbuild docs</title>
<meta name="description" content="One step before xcodebuild." />
<link rel="canonical" href="https://warmbuild.dev/docs/ci/" /></head><body>
<nav class="toc"><a href="/docs/">Docs</a></nav>
<main id="main" class="prose">
  <header class="docs-head"><p class="label">Get started</p><h1>CI: the GitHub Action</h1></header>
  <p>Add <b>one</b> step &amp; keep <code>xcodebuild</code>. See <a href="/docs/mac/">Mac</a>.</p>
  <ul><li>First</li><li>Second</li></ul>
  <figure class="code"><div class="code-bar"><span class="code-name">build.yml</span>
  <button data-copy="x"><svg><path d="M0"/></svg></button></div>
  <pre><code><span class="ln">jobs:</span><span class="ln">  <span class="k">build</span>: x</span></code></pre></figure>
  <table><tr><th>Runner</th><th>Price</th></tr><tr><td>macOS</td><td>$0.062</td></tr></table>
  <nav class="pager"><a href="/docs/mac/">Next</a></nav>
</main></body></html>`;

describe("Markdown twins", () => {
  const markdown = pageMarkdown(PAGE, SITE) ?? "";

  it("opens with the h1, the description and the address", () => {
    expect(
      markdown.startsWith("# CI: the GitHub Action\n\n> One step before xcodebuild.\n\n"),
    ).toBe(true);
    expect(markdown).toContain("Source: https://warmbuild.dev/docs/ci/");
    expect(markdown).not.toContain("Get started");
  });

  it("keeps inline markup, with root-relative links made absolute", () => {
    expect(markdown).toContain(
      "Add **one** step & keep `xcodebuild`. See [Mac](https://warmbuild.dev/docs/mac/).",
    );
  });

  it("writes code blocks line by line, named after their file", () => {
    expect(markdown).toContain('``` title="build.yml"\njobs:\n  build: x\n```');
  });

  it("writes lists and tables, and leaves navigation and buttons out", () => {
    expect(markdown).toContain("- First\n- Second");
    expect(markdown).toContain("| Runner | Price |\n| --- | --- |\n| macOS | $0.062 |");
    expect(markdown).not.toContain("Next");
    expect(markdown).not.toContain("Docs](");
  });

  it("has nothing to say about a page without <main>", () => {
    expect(pageMarkdown("<html><body><p>hi</p></body></html>", SITE)).toBeUndefined();
  });
});

describe("head tags", () => {
  it("fills Open Graph, Twitter and the Markdown link from the page's own title", () => {
    const head = seoHead(PAGE, "/repo/apps/web/ui/docs/ci/index.html");
    expect(head).toContain('<meta property="og:title" content="CI: the GitHub Action" />');
    expect(head).toContain('<meta property="og:url" content="https://warmbuild.dev/docs/ci/" />');
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(head).toContain('<link rel="alternate" type="text/markdown" href="/docs/ci/index.md"');
    expect(head).toContain('"@type":"BreadcrumbList"');
  });

  it("does not repeat a tag the page sets itself", () => {
    const page = PAGE.replace("</head>", '<meta property="og:title" content="Own" /></head>');
    expect(seoHead(page, "/repo/apps/web/ui/docs/ci/index.html")).not.toContain("og:title");
  });

  it("keeps the dashboard out of the index", () => {
    expect(seoHead("<html></html>", "/repo/apps/web/ui/app/index.html")).toBe(
      '<meta name="robots" content="noindex, nofollow" />',
    );
  });
});

describe("agent files", () => {
  it("lists every guide with what it covers", () => {
    expect(llmsTxt()).toMatch(
      /- \[Warm Xcode builds for coding agents\]\(https:\/\/warmbuild\.dev\/guides\/xcode-builds-for-coding-agents\/\): \S/,
    );
    expect(sitemapXml()).toContain("<loc>https://warmbuild.dev/guides/macos-runner-cost/</loc>");
  });

  it("tells agents how to wait for the cache and read the exit codes", () => {
    expect(llmsTxt()).toContain("`warmbuild wait`");
    expect(llmsTxt()).toContain("124 a wait ran out");
    expect(llmsFullTxt()).toContain("`schemaVersion: 1`");
  });

  it("puts the built pages into llms-full.txt one heading level down", () => {
    const full = llmsFullTxt([
      { path: "/docs/ci/", markdown: "# CI\n\n```\n# not a heading\n```" },
    ]);
    expect(full).toContain("## CI\n\n```\n# not a heading\n```");
  });

  it("publishes benchmarks as medians with their range, and says what they leave out", () => {
    const html = scoreboardHtml();
    const text = benchmarksText();
    for (const bench of BENCHMARKS) {
      const without = `${bench.withoutS.median} s (${bench.withoutS.min}–${bench.withoutS.max})`;
      expect(html).toContain(`>${bench.project}</a>`);
      expect(text).toContain(without);
    }
    expect(html).toContain("the best case for a cache");
    expect(html).toContain("not packages, asset catalogs or linking");
    expect(html).toContain("https://github.com/warmbuild/bench");
    expect(`${html}${text}`.toLowerCase()).not.toContain("up to");
  });
});

describe("the benchmarks guide", () => {
  // The bench's same-runner check (three rounds), which the list does not hold.
  const SAME_RUNNER_CHECK = ["1.7×", "1.0×"];

  it("draws its table from the measured list", () => {
    expect(guide).toContain("<!--benchmarks:table-->");
    const table = renderGuide("<!--benchmarks:table-->");
    for (const bench of BENCHMARKS) expect(table).toContain(bench.commit);
  });

  it("quotes in its prose only speedups the bench measured", () => {
    const measured = BENCHMARKS.flatMap(({ speedup }) =>
      [speedup.median, speedup.min, speedup.max].map((ratio) => `${ratio.toFixed(1)}×`),
    );
    const known = [...measured, ...SAME_RUNNER_CHECK];
    const quoted = guide.match(/\d+\.\d+×/g) ?? [];
    expect(quoted.filter((figure) => !known.includes(figure))).toEqual([]);
    expect(guide.toLowerCase()).not.toContain("up to");
  });

  it("puts one range on the landing page, from the lowest to the highest figure", () => {
    const page = renderLanding(landing);
    const keysStart = page.indexOf('<ul class="keys"');
    const keys = page.slice(keysStart, page.indexOf("</ul>", keysStart));
    const figures = BENCHMARKS.map((bench) => bench.speedup.median.toFixed(1)).toSorted();
    expect(keys).toContain(`>${figures[0]}–${figures.at(-1)}×</b>`);
    expect(keys.toLowerCase()).not.toContain("up to");
  });

  it("races IceCubes on its measured medians", () => {
    const html = raceHtml();
    const iceCubes = BENCHMARKS.find((bench) => bench.project === "IceCubes")!;
    expect(html).toContain(`data-seconds="${iceCubes.withoutS.median}"`);
    expect(html).toContain(`data-seconds="${iceCubes.cachedS.median}"`);
    expect(html).toContain(`${iceCubes.speedup.median.toFixed(1)}× faster`);
  });
});

describe("the Mac measurement", () => {
  const macSection = () => {
    const page = renderLanding(landing);
    const start = page.indexOf('<section id="mac"');
    return page.slice(start, page.indexOf("</section>", start));
  };

  const sumOf = (pick: (task: MacTaskWork) => number) =>
    MAC_BUILD.tasks.reduce((total, task) => total + pick(task), 0);

  it("adds its task kinds up to the CPU work it quotes", () => {
    expect(sumOf((task) => task.withoutS)).toBe(MAC_BUILD.withoutWorkS);
    expect(sumOf((task) => task.cachedS)).toBe(MAC_BUILD.cachedWorkS);
    expect(macWorkRatio()).toBe("2.4×");
  });

  it("puts the same figures on the landing page, the docs table and llms.txt", () => {
    const section = macSection();
    const table = macMeasuredHtml();
    for (const text of [section, table, llmsTxt(), benchmarksText()]) {
      expect(text).toContain(macTasksText());
      expect(text).toContain(`${MAC_BUILD.cachedWorkS} s`);
    }
    expect(section).toContain("warmbuild start");
    expect(section).toContain('href="/docs/mac/#mac-measured"');
  });

  it("never promises a tenfold Mac build", () => {
    const section = macSection();
    expect(section).not.toMatch(/\b1\d×/);
    expect(`${section}${macBuildText()}`.toLowerCase()).not.toContain("faster build");
  });
});
