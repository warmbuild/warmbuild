// The change a checkup ends with: the planner run on real-shaped workflows, and what it leaves out.
import { describe, expect, it } from "@effect/vitest";
import {
  checkupChange,
  CHECKUP_ACTION_REF,
  localCallees,
  type ChangeInput,
} from "../src/checkup-change.ts";
import { buildsInAction, localActions } from "../src/workflow-setup.ts";

// Alamofire's ci.yml, as the checkup's own fixtures have it.
const workflows = import.meta.glob<string>("./fixtures/checkup/*.yml", {
  query: "?raw",
  import: "default",
  eager: true,
});
const alamofire = workflows["./fixtures/checkup/alamofire-ci.yml"] ?? "";

const input = (overrides: Partial<ChangeInput>): ChangeInput => ({
  repository: "acme/app",
  defaultBranch: "main",
  workflows: [],
  missing: [],
  callees: [],
  actions: [],
  selfHostedJobs: 0,
  ...overrides,
});

const COMPOSITE =
  "runs:\n  using: composite\n  steps:\n" +
  "    - run: xcodebuild test -scheme App\n      shell: bash\n";

const viaAction = [
  "jobs:",
  "  test:",
  "    runs-on: xcode-27",
  "    permissions:",
  "      contents: read",
  "    steps:",
  "      - uses: actions/checkout@v5",
  "      - name: Unit tests",
  "        uses: ./.github/actions/unit-test-scheme",
  "",
].join("\n");

describe("checkupChange", () => {
  it("adds the step and id-token to a real workflow, with a link to GitHub's editor", () => {
    const change = checkupChange(
      input({ workflows: [{ path: ".github/workflows/ci.yml", text: alamofire }] }),
    );
    const file = change.files[0]!;
    expect(file.patch).toContain(`+      - uses: ${CHECKUP_ACTION_REF}`);
    expect(file.patch).toContain("+      id-token: write");
    expect(file.editUrl).toBe("https://github.com/acme/app/edit/main/.github/workflows/ci.yml");
    expect(file.jobs.every((job) => job.status === "add")).toBe(true);
  });

  it("finds a build inside a local action, on a Mac labelled after Xcode", () => {
    const change = checkupChange(
      input({
        workflows: [{ path: ".github/workflows/tests.yml", text: viaAction }],
        actions: [{ path: "./.github/actions/unit-test-scheme", text: COMPOSITE }],
      }),
    );
    const lines = change.files[0]!.text.split("\n");
    const step = lines.indexOf(`      - uses: ${CHECKUP_ACTION_REF}`);
    expect(step).toBeGreaterThan(lines.indexOf("      - uses: actions/checkout@v5"));
    expect(step).toBeLessThan(lines.indexOf("      - name: Unit tests"));
    expect(lines).toContain("      id-token: write");
  });

  it("leaves a macOS workflow without a build alone, and says so", () => {
    const lint =
      "jobs:\n  lint:\n    runs-on: macos-26\n    steps:\n      - run: swiftformat --lint .\n";
    const change = checkupChange(
      input({ workflows: [{ path: ".github/workflows/lint.yml", text: lint }] }),
    );
    expect(change.files).toEqual([]);
    expect(change.unknowns.join(" ")).toContain(
      "`.github/workflows/lint.yml` ran on macOS without",
    );
  });

  it("names what it cannot see: self-hosted Macs, files gone from the default branch", () => {
    const change = checkupChange(
      input({ selfHostedJobs: 12, missing: [".github/workflows/old.yml"] }),
    );
    expect(change.unknowns[0]).toContain("12 macOS jobs ran on self-hosted or third-party runners");
    expect(change.unknowns[1]).toContain(
      "`.github/workflows/old.yml` ran on macOS but is not on `main`",
    );
  });

  it("gives a caller of a local workflow that builds id-token: write", () => {
    const caller = "jobs:\n  ios:\n    uses: ./.github/workflows/build.yml\n";
    const callee =
      "on:\n  workflow_call:\njobs:\n  build:\n    runs-on: macos-26\n" +
      "    steps:\n      - run: xcodebuild build\n";
    const change = checkupChange(
      input({
        workflows: [{ path: ".github/workflows/ci.yml", text: caller }],
        callees: [{ path: ".github/workflows/build.yml", text: callee }],
      }),
    );
    expect(change.files.map((file) => file.path)).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/build.yml",
    ]);
    expect(change.files[0]!.jobs[0]!.status).toBe("calls");
  });
});

describe("what the fetch reads next", () => {
  it("lists local reusable workflows and local actions, once each", () => {
    const text =
      "jobs:\n  a:\n    uses: ./.github/workflows/b.yml\n" +
      "  c:\n    uses: './.github/workflows/b.yml'\n";
    expect(localCallees([{ path: ".github/workflows/a.yml", text }])).toEqual([
      ".github/workflows/b.yml",
    ]);
    expect(localActions(viaAction)).toEqual(["./.github/actions/unit-test-scheme"]);
  });

  it("tells a composite action that builds from one that does not", () => {
    expect(buildsInAction(COMPOSITE)).toBe(true);
    expect(
      buildsInAction(
        "runs:\n  using: composite\n  steps:\n    - run: echo hi\n      shell: bash\n",
      ),
    ).toBe(false);
    expect(buildsInAction("runs:\n  using: node20\n  main: index.js\n")).toBe(false);
  });
});
