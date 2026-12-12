import { describe, expect, it } from "@effect/vitest";
import { changes, NEW_WORKFLOW_PATH, newWorkflow, planWorkflow } from "../../src/workflow/setup.ts";
import { expected, fixture, options, read } from "./workflow-fixtures.ts";

const workflow = (on: string) => ({
  path: ".github/workflows/ci.yml",
  text: `${on}\njobs:\n  b:\n    runs-on: macos-15\n    steps:\n      - run: xcodebuild\n`,
});
const firstLines = (on: string, count: number) =>
  planWorkflow(workflow(on), options).text.split("\n").slice(0, count).join("\n");

describe("the trigger for Fill the cache now", () => {
  it("is added to `on:` in the form the file writes it", () => {
    expect(firstLines("on: pull_request", 1)).toBe("on: [pull_request, workflow_dispatch]");
    expect(firstLines("on: [push, pull_request]", 1)).toBe(
      "on: [push, pull_request, workflow_dispatch]",
    );
    expect(firstLines("on:\n  - push", 3)).toBe("on:\n  - push\n  - workflow_dispatch");
    expect(firstLines("on:\n  push:\n    branches: [main]", 4)).toBe(
      "on:\n  push:\n    branches: [main]\n  workflow_dispatch:",
    );
  });

  it("goes into a workflow that is set up already, and only there", () => {
    const plan = planWorkflow(fixture("set-up"), options);
    expect(plan.notes).toEqual([]);
    const without = {
      ...fixture("set-up"),
      text: read("set-up.yml").replace(/^on: .*$/m, "on: push"),
    };
    expect(planWorkflow(without, options).patch).toContain("+on: [push, workflow_dispatch]");
  });

  it("is never added to a reusable workflow or one without an Xcode job", () => {
    expect(planWorkflow(fixture("reusable-build"), options).text).toBe(expected("reusable-build"));
    expect(changes(planWorkflow(fixture("no-xcode"), options))).toBe(false);
  });

  it("says when no run of the workflow writes the cache by itself", () => {
    const plan = planWorkflow(workflow("on: pull_request"), options);
    expect(plan.notes).toEqual([
      expect.stringContaining("`workflow_dispatch` goes into `on:`"),
      expect.stringContaining("does not run on pushes"),
    ]);
  });

  it("asks for it by hand in a flow map", () => {
    const plan = planWorkflow(workflow("on: { push: { branches: [main] } }"), options);
    expect(plan.notes).toEqual([expect.stringContaining("by hand")]);
  });
});

describe("a new workflow", () => {
  it("is one the planner sees as set up", () => {
    const text = newWorkflow({ ...options, defaultBranch: "develop" });
    expect(text).toContain("branches: [develop]");
    const plan = planWorkflow({ path: NEW_WORKFLOW_PATH, text }, options);
    expect(plan.jobs).toEqual([{ job: "build", status: "set-up", notes: [] }]);
  });
});
