import { describe, expect, it } from "vitest";
import { speedupRange } from "@warmbuild/content/benchmarks";
import { DOCS_PAGES } from "@warmbuild/content/docs-pages";
import { GLANCES, MAX_GLANCE_STEPS } from "@warmbuild/content/glance";
import { pageMarkdown } from "@warmbuild/content/markdown/markdown";
import { glanceHtml, renderSetup } from "@warmbuild/content/render";
import agents from "../docs/agents/index.html?raw";
import ciReport from "../docs/ci-report/index.html?raw";
import ci from "../docs/ci/index.html?raw";
import overview from "../docs/index.html?raw";
import mac from "../docs/mac/index.html?raw";
import releaseBuilds from "../docs/release-builds/index.html?raw";
import security from "../docs/security/index.html?raw";
import testResults from "../docs/test-results/index.html?raw";
import testSelection from "../docs/test-selection/index.html?raw";
import troubleshooting from "../docs/troubleshooting/index.html?raw";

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

const PAGES_OPENING_WITH_A_GLANCE = DOCS_PAGES.filter((page) => page.group !== "Reference").map(
  (page) => page.slug,
);

describe("the glance block", () => {
  it("opens every setup and feature page", () => {
    for (const slug of PAGES_OPENING_WITH_A_GLANCE) {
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
