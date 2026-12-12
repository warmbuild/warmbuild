import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { devPaths } from "../src/dev.ts";
import { launchAgentPlist, parseLaunchdPid } from "../src/launch-agent.ts";
import { install, launcher } from "../src/program-install.ts";

describe("checkouts", () => {
  it("writes a LaunchAgent that runs the installed bundle read-only unless asked", () => {
    const paths = devPaths("/Users/dev/.warmbuild", "bundle");
    const plist = launchAgentPlist(paths, launcher(paths, "/opt/homebrew/bin/node"), false);
    expect(plist).toContain("<string>/opt/homebrew/bin/node</string>");
    expect(plist).toContain("<string>/Users/dev/.warmbuild/bin/warmbuild.mjs</string>");
    expect(plist).toContain("<string>daemon</string>");
    expect(plist).not.toContain("--write");
    expect(launchAgentPlist(paths, launcher(paths, "/opt/homebrew/bin/node"), true)).toContain(
      "<string>--write</string>",
    );
  });

  it("runs the single binary itself, with no node and no bundle", () => {
    const paths = devPaths("/Users/dev/.warmbuild", "binary");
    expect(paths.program).toBe("/Users/dev/.warmbuild/bin/warmbuild");
    const plist = launchAgentPlist(paths, launcher(paths, "/opt/homebrew/bin/node"), false);
    expect(plist).toContain(
      "<array>\n    <string>/Users/dev/.warmbuild/bin/warmbuild</string>\n    <string>daemon</string>",
    );
    expect(plist).not.toContain("node");
    expect(plist).not.toContain("warmbuild.mjs");
  });

  it.effect("installs the running binary as the command and drops a stale bundle", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "wb-binary-"));
      const paths = devPaths(home, "binary");
      const running = join(home, "downloaded-warmbuild");
      writeFileSync(running, "binary v2");
      mkdirSync(paths.bin, { recursive: true });
      writeFileSync(paths.bundle, "// an older bundle");
      const installed = yield* install(paths, running);
      expect(installed.launcher).toEqual([paths.command]);
      expect(readFileSync(paths.command, "utf8")).toBe("binary v2");
      expect(statSync(paths.command).mode & 0o777).toBe(0o755);
      expect(existsSync(paths.bundle)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("start on a slow Mac", () => {
  it("reads the running process from launchctl print, and nothing when it is not running", () => {
    const printed = "gui/501/com.warmbuild.cache = {\n\tstate = running\n\tpid = 68903\n}";
    expect(parseLaunchdPid(printed)).toBe(68903);
    expect(parseLaunchdPid("gui/501/com.warmbuild.cache = {\n\tstate = waiting\n}")).toBe(
      undefined,
    );
  });
});
