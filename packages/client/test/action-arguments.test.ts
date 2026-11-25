import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The Action's steps hand the workflow's inputs to the bundled client (action/client). Inputs such
// as -skip-testing arguments start with "-"; the client must read them as values, not flags.

const root = join(import.meta.dirname, "../../..");

const runStep = (script: string, inputs: Record<string, string>) => {
  const temp = mkdtempSync(join(tmpdir(), "wb-args-"));
  const files = { GITHUB_OUTPUT: join(temp, "out"), GITHUB_ENV: join(temp, "env") };
  for (const file of Object.values(files)) writeFileSync(file, "");
  const env = { PATH: process.env.PATH ?? "", HOME: temp, RUNNER_TEMP: temp, GITHUB_WORKSPACE: temp, ...files, ...inputs };
  return spawnSync(process.execPath, [join(root, "action", script)], { env, encoding: "utf8", timeout: 60_000 });
};

describe("the Action's arguments to the client", () => {
  it("passes test-cache's -skip-testing and -only-testing arguments as values", () => {
    const step = runStep("test-cache.mjs", {
      INPUT_DERIVED_DATA: "/nonexistent",
      INPUT_DESTINATION: "platform=macOS",
      INPUT_ARGS: "-skip-testing:AppUITests",
      INPUT_EXTRA_KEY: "-fixture-v2",
      WARMBUILD_ONLY_TESTING: "-only-testing:AppTests/CartTests",
    });
    expect(step.stdout).not.toMatch(/Unrecognized flag|Missing value/);
    expect(step.stdout).toContain("no .xctestrun");
  });

  it("passes step-cache's name, command and extra key as values", () => {
    const step = runStep("step-cache.mjs", { INPUT_NAME: "-lint", INPUT_RUN: "true -x", INPUT_EXTRA_KEY: "-k" });
    expect(step.stdout).not.toMatch(/Unrecognized flag|Missing value/);
    expect(step.status).toBe(0);
  });
});
