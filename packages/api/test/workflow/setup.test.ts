import { describe, expect, it } from "@effect/vitest";
import { parse } from "yaml";
import { changes, planWorkflow, planWorkflows } from "../../src/workflow/setup.ts";
import { expected, fixture, options, statuses } from "./workflow-fixtures.ts";

type Permissions = Record<string, string>;
interface ParsedWorkflow {
  readonly permissions?: Permissions;
  readonly jobs: Record<string, { steps: Array<{ uses?: string }>; permissions?: Permissions }>;
}

describe("planning the Warmbuild step", () => {
  it.each([
    "basic",
    "fastlane",
    "matrix",
    "read-all",
    "set-up-without-permission",
    "no-trailing-newline",
  ])("edits %s.yml into its expected file", (name) => {
    expect(planWorkflow(fixture(name), options).text).toBe(expected(name));
  });

  it("puts the step after the checkout, and gives only the Mac job permissions", () => {
    const plan = planWorkflow(fixture("basic"), options);
    expect(plan.jobs).toEqual([
      {
        job: "build",
        status: "add",
        notes: [expect.stringContaining("default token permissions")],
      },
    ]);
    expect(plan.added).toEqual([7, 12, 13, 14, 17]);
    expect(plan.text.split("\n")[16]).toBe("      - uses: warmbuild/action@v1");
  });

  it("keeps comments and layout, so only the new lines differ", () => {
    const plan = planWorkflow(fixture("basic"), options);
    const removed = plan.patch
      .split("\n")
      .filter((line) => line.startsWith("-") && !line.startsWith("---"));
    expect(removed).toEqual([]);
    expect(plan.text).toContain("actions/checkout@v4 # full history is not needed");
  });

  it("goes after setup-xcode, since the Action reads the selected Xcode, and skips Android lanes", () => {
    expect(statuses("fastlane")).toEqual([["beta", "add"]]);
    const lines = planWorkflow(fixture("fastlane"), options).text.split("\n");
    const step = lines.indexOf("    - uses: warmbuild/action@v1");
    expect(lines.slice(step - 3, step)).toContain("    - uses: maxim-lobanov/setup-xcode@v1");
    expect(lines.indexOf("    - run: bundle exec fastlane ios beta")).toBeGreaterThan(step);
  });

  it("adds id-token to the workflow's own permissions when it lists them", () => {
    expect(planWorkflow(fixture("fastlane"), options).patch).toContain(
      "+  id-token: write\n jobs:",
    );
  });

  it("guards a mixed matrix, names each build, and passes a checkout path", () => {
    const plan = planWorkflow(fixture("matrix"), options);
    expect(plan.text).toContain("if: runner.os == 'macOS'");
    expect(plan.text).toContain("build: ${{ matrix.os }}-${{ matrix.scheme }}");
    expect(plan.text).toContain("workspace: ${{ github.workspace }}/src");
  });

  it("produces valid YAML whose job has the step and the permission", () => {
    for (const name of ["basic", "fastlane", "matrix", "read-all"]) {
      const workflow: ParsedWorkflow = parse(planWorkflow(fixture(name), options).text);
      const job = Object.values(workflow.jobs)[0]!;
      expect(job.steps.map((step) => step.uses)).toContain("warmbuild/action@v1");
      const permissions = job.permissions ?? workflow.permissions ?? {};
      expect(permissions["id-token"]).toBe("write");
    }
  });

  it("replaces read-all with a job block that keeps the checkout readable", () => {
    const plan = planWorkflow(fixture("read-all"), options);
    expect(plan.jobs[0]?.notes).toEqual([
      expect.stringContaining("do not include `id-token: write`"),
    ]);
    expect(plan.patch).toContain(
      "+    permissions:\n+      contents: read\n+      id-token: write\n",
    );
  });

  it("leaves a workflow alone that already runs the Action with OIDC", () => {
    const plan = planWorkflow(fixture("set-up"), options);
    expect(plan.jobs).toEqual([{ job: "build", status: "set-up", notes: [] }]);
    expect(changes(plan)).toBe(false);
  });

  it("fixes only the permission of a workflow that runs the Action without OIDC", () => {
    const plan = planWorkflow(fixture("set-up-without-permission"), options);
    expect(plan.jobs.map((job) => job.status)).toEqual(["set-up"]);
    expect(plan.patch).toContain("-  id-token: none\n+  id-token: write\n");
  });

  it("says when the step comes after the build", () => {
    const file = {
      path: ".github/workflows/late.yml",
      text: "on: push\npermissions: write-all\njobs:\n  b:\n    runs-on: macos-15\n    steps:\n      - run: xcodebuild\n      - uses: warmbuild/action@v1\n",
    };
    expect(planWorkflow(file, options).jobs[0]?.notes).toEqual([
      expect.stringContaining("move it before"),
    ]);
  });

  it("plans a reusable workflow and gives its local caller id-token too", () => {
    const plans = planWorkflows([fixture("reusable-caller"), fixture("reusable-build")], options);
    expect(plans.map((plan) => plan.text)).toEqual([
      expected("reusable-caller"),
      expected("reusable-build"),
    ]);
    expect(plans[0]?.jobs.map((job) => [job.job, job.status])).toEqual([
      ["ios", "calls"],
      ["shared", "remote-call"],
    ]);
    expect(plans[1]?.jobs[0]?.notes).toEqual([
      expect.stringContaining("permissions its caller passed"),
    ]);
  });

  it("does not touch a caller whose local workflow does not build with Xcode", () => {
    const plan = planWorkflows([fixture("reusable-caller"), fixture("no-xcode")], options)[0]!;
    expect(plan.jobs.map((job) => job.status)).toEqual(["remote-call"]);
    expect(changes(plan)).toBe(false);
  });

  it("reports steps in flow style for a manual change", () => {
    expect(statuses("flow-steps")).toEqual([["build", "manual"]]);
    expect(changes(planWorkflow(fixture("flow-steps"), options))).toBe(false);
  });

  it("finds nothing in a Mac job that only runs swift test", () => {
    expect(statuses("no-xcode")).toEqual([]);
  });

  it("returns the first line of a YAML error and plans nothing", () => {
    const plan = planWorkflow(fixture("invalid"), options);
    expect(plan.error).toMatch(/^Flow sequence in block collection/);
    expect(plan.error).not.toContain("\n");
    expect(plan.jobs).toEqual([]);
  });

  it("reads `[self-hosted, macOS]` as a Mac, and an unresolved expression as one when it runs xcodebuild", () => {
    const file = {
      path: ".github/workflows/x.yml",
      text: "on: push\njobs:\n  b:\n    runs-on: ${{ inputs.runner }}\n    steps:\n      - run: xcodebuild\n",
    };
    expect(planWorkflow(file, options).jobs[0]?.notes).toContain(
      "`runs-on` is an expression; the plan takes it for a Mac because the job runs xcodebuild.",
    );
    expect(statuses("fastlane")[0]).toEqual(["beta", "add"]);
  });

  it("uses the file's own indentation", () => {
    const file = {
      path: ".github/workflows/four.yml",
      text: "on: push\njobs:\n    b:\n        runs-on: macos-15\n        steps:\n            - run: xcodebuild\n",
    };
    expect(planWorkflow(file, options).text).toBe(
      "on: [push, workflow_dispatch]\njobs:\n    b:\n        runs-on: macos-15\n        permissions:\n            contents: read\n" +
        "            id-token: write\n        steps:\n            - uses: warmbuild/action@v1\n            - run: xcodebuild\n",
    );
  });
});
