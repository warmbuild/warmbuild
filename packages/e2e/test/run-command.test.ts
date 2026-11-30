// `warmbuild run` around a build: its own short-lived server, the build's exit code, and one
// cache line on stderr. The server's routine log lines (which its logger writes to stdout) stay
// out of the build's output, so `warmbuild run -- xcodebuild … | xcbeautify` reads only the build.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "packages/client/dist/warmbuild.mjs");

// Any exit code but 0 and 1, so passing it through is told apart from the CLI's own failures.
const BUILD_EXIT_CODE = 3;

const run = (...args: Array<string>) => {
  const home = mkdtempSync(join(tmpdir(), "wb-run-"));
  const env = { PATH: process.env.PATH ?? "", HOME: home };
  const where = ["--socket", join(home, "s.sock"), "--dir", join(home, "store")];
  return spawnSync(
    process.execPath,
    [
      cli,
      ...args,
      "run",
      ...where,
      "--",
      process.execPath,
      "-e",
      `process.exit(${BUILD_EXIT_CODE})`,
    ],
    { env, encoding: "utf8", cwd: home },
  );
};

describe("warmbuild run", () => {
  it("exits with the build's code and prints only its cache line", () => {
    const result = run();
    expect(result.status).toBe(BUILD_EXIT_CODE);
    expect(result.stdout).toBe("");
    const lines = result.stderr.trim().split("\n");
    expect(lines).toEqual([expect.stringMatching(/^warmbuild: /)]);
  });

  it("shows the server's log with --log-level debug", () => {
    const result = run("--log-level", "debug");
    expect(result.status).toBe(BUILD_EXIT_CODE);
    expect(result.stdout + result.stderr).toContain("warmbuild: listening on");
  });
});
