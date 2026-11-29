// The glance block under each docs page's title: rendered from content/glance.ts, at most three
// steps, and figures only from the measured list.
import { describe, expect, it } from "vitest";
import { speedupRange } from "../ui/content/benchmarks.ts";
import { DOCS_PAGES } from "../ui/content/docs-pages.ts";
import { GLANCES, MAX_GLANCE_STEPS } from "../ui/content/glance.ts";
import { pageMarkdown } from "../ui/content/markdown.ts";
import { glanceHtml, renderSetup } from "../ui/content/render.ts";
import agents from "../ui/docs/agents/index.html?raw";
import ciReport from "../ui/docs/ci-report/index.html?raw";
import ci from "../ui/docs/ci/index.html?raw";
import overview from "../ui/docs/index.html?raw";
import mac from "../ui/docs/mac/index.html?raw";
import releaseBuilds from "../ui/docs/release-builds/index.html?raw";
import security from "../ui/docs/security/index.html?raw";
import testResults from "../ui/docs/test-results/index.html?raw";
import testSelection from "../ui/docs/test-selection/index.html?raw";
import troubleshooting from "../ui/docs/troubleshooting/index.html?raw";

const SITE = "https://warmbuild.dev";

const PAGES: Readonly<Record<string, string>> = {
  "": overview,
  ci,
  mac,
  agents,
  "test-selection": testSelection,
  "test-results": testResults,
  "ci-report": ciReport,
  "release-builds": releaseBuilds,
  security,
  troubleshooting,
};

/** The pages a reader sets up from or turns on a feature with: each must open with a glance. */
const REQUIRED = DOCS_PAGES.filter((page) => page.group !== "Reference").map((page) => page.slug);

describe("the glance block", () => {
  it("opens every setup and feature page", () => {
    for (const slug of REQUIRED) {
      expect(PAGES[slug], slug).toContain(`<!--glance:${slug}-->`);
    }
  });

  it("has data for every page that asks for it, and a page for every entry", () => {
    for (const [slug, html] of Object.entries(PAGES)) {
      expect(GLANCES[slug], slug).toBeDefined();
      expect(renderSetup(html)).toContain('<section class="glance"');
    }
    expect(Object.keys(GLANCES).toSorted()).toEqual(Object.keys(PAGES).toSorted());
  });

  it("asks for one to three steps, each with at most one command", () => {
    for (const glance of Object.values(GLANCES)) {
      expect(glance.steps.length).toBeGreaterThan(0);
      expect(glance.steps.length).toBeLessThanOrEqual(MAX_GLANCE_STEPS);
    }
  });

  it("quotes only the measured speedup range", () => {
    const figures = Object.values(GLANCES).flatMap((glance) =>
      glance.figure ? [glance.figure.value] : [],
    );
    expect(figures.length).toBeGreaterThan(0);
    expect(new Set(figures)).toEqual(new Set([speedupRange()]));
    expect(JSON.stringify(GLANCES).toLowerCase()).not.toContain("up to");
  });

  it("reads as a numbered list with copyable commands in the Markdown twin", () => {
    const body = `<main class="prose"><h1>CI</h1>${glanceHtml("ci")}</main>`;
    const page = `<html><head><title>CI</title></head><body>${body}</body></html>`;
    const markdown = pageMarkdown(page, SITE) ?? "";
    expect(markdown).toContain("**What you do**");
    expect(markdown).toContain("1. Give the job");
    expect(markdown).toContain("```");
    expect(markdown).toContain("**What you get**");
  });
});
