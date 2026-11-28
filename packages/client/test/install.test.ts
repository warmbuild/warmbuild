import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// install.sh (served by the web app, copied to the Action repository) against a local download.
const script = join(import.meta.dirname, "../../../apps/web/ui/public/install.sh");
const files = new Map<string, string>();
let base: string;
const server = createServer((req, res) => {
  const body = files.get(req.url ?? "");
  res.writeHead(body === undefined ? 404 : 200);
  res.end(body ?? "");
});

const publish = (bundle: string, checksumOf = bundle) => {
  files.set("/warmbuild.mjs", bundle);
  files.set("/warmbuild.mjs.sha256", `${createHash("sha256").update(checksumOf).digest("hex")}  warmbuild.mjs\n`);
};

// Asynchronous: the download server runs in this process.
const run = (home: string, args: Array<string> = [], env: Record<string, string> = {}, cwd = home) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("sh", [script, ...args], {
      cwd,
      env: { PATH: process.env.PATH ?? "", HOME: home, SHELL: "/bin/zsh", WARMBUILD_HOME: join(home, ".warmbuild"), WARMBUILD_DOWNLOAD_URL: base, WARMBUILD_ANY_OS: "1", WARMBUILD_INTERACTIVE: "0", ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("install.sh", () => {
  it("installs a checked bundle and a wrapper with an absolute node path, and updates in place", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish('console.log("v1", process.argv.slice(2).join(" "))');
    const first = await run(home);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('export PATH="');
    const wrapper = join(home, ".warmbuild/bin/warmbuild");
    expect(readFileSync(wrapper, "utf8")).toMatch(/^#!\/bin\/sh\nexec "\/.+node[^"]*" ".+\/warmbuild\.mjs" "\$@"\n$/);
    expect(execFileSync(wrapper, ["status"], { encoding: "utf8" })).toBe("v1 status\n");
    publish('console.log("v2")');
    expect((await run(home)).status).toBe(0);
    expect(execFileSync(wrapper, { encoding: "utf8" })).toBe("v2\n");
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });

  it("links the command into ~/.local/bin, and needs no profile line when that is on PATH", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish('console.log("linked")');
    const linkDir = join(home, ".local/bin");
    const r = await run(home, [], { PATH: `${linkDir}:${process.env.PATH ?? ""}` });
    expect(r.status, r.stderr).toBe(0);
    expect(readlinkSync(join(linkDir, "warmbuild"))).toBe(join(home, ".warmbuild/bin/warmbuild"));
    expect(execFileSync(join(linkDir, "warmbuild"), { encoding: "utf8" })).toBe("linked\n");
    expect(r.stdout).not.toContain("add it to PATH");
    expect(r.stdout).toContain("cd <your repository> && warmbuild start");
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });

  it("installs the latest release while the pinned one is not published yet", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish('console.log("latest")');
    const r = await run(home, [], { WARMBUILD_DOWNLOAD_URL: `${base}/unpublished`, WARMBUILD_LATEST_URL: base });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("is not published yet; installing the latest release");
    expect(execFileSync(join(home, ".warmbuild/bin/warmbuild"), { encoding: "utf8" })).toBe("latest\n");
    const none = await run(mkdtempSync(join(tmpdir(), "wb-install-")), [], { WARMBUILD_DOWNLOAD_URL: `${base}/unpublished`, WARMBUILD_LATEST_URL: `${base}/also-missing` });
    expect(none.status).toBe(1);
  });

  it("installs nothing when the checksum does not match", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish('console.log("tampered")', 'console.log("v1")');
    const r = await run(home);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("checksum mismatch");
    expect(existsSync(join(home, ".warmbuild/bin/warmbuild.mjs"))).toBe(false);
  });

  it("edits the shell profile only when asked, once", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish('console.log("v1")');
    expect((await run(home, ["--add-to-path"])).status).toBe(0);
    expect((await run(home, ["--add-to-path"])).status).toBe(0);
    const profile = readFileSync(join(home, ".zshrc"), "utf8");
    expect(profile.match(/\.local\/bin/g)).toHaveLength(1);
    expect((await run(home, ["--bogus"])).status).toBe(1);
  });

  // A bundle that records how it was called: `login --check` succeeds once `login` ran.
  const recorder = `
    const fs = require("node:fs"), path = require("node:path");
    const home = process.env.WARMBUILD_HOME, args = process.argv.slice(2).join(" ");
    fs.appendFileSync(path.join(home, "calls"), args + "\\n");
    if (args === "login --check") process.exit(fs.existsSync(path.join(home, "signed-in")) ? 0 : 1);
    if (args === "login") fs.writeFileSync(path.join(home, "signed-in"), "");
    if (args === "start") fs.writeFileSync(path.join(home, "repos.json"), "{}");
  `.replace("const fs", "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const fs");
  const calls = (home: string) => (existsSync(join(home, ".warmbuild/calls")) ? readFileSync(join(home, ".warmbuild/calls"), "utf8").trim().split("\n") : []);

  it("without a terminal: prints the PATH and login steps, starts only in a repository or on an update", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish(recorder);
    const outside = await run(home);
    expect(outside.status, outside.stderr).toBe(0);
    expect(outside.stdout).toContain("add it to PATH");
    expect(outside.stdout).toContain(".local/bin/warmbuild login");
    expect(outside.stdout).toContain("cd <your repository> &&");
    expect(calls(home)).toEqual(["login --check"]);
    expect(existsSync(join(home, ".zshrc"))).toBe(false);

    const repo = join(home, "app");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const inside = await run(home, [], {}, repo);
    expect(inside.status, inside.stderr).toBe(0);
    expect(calls(home)).toEqual(["login --check", "login --check", "start"]);
    // An update from anywhere restarts the cache that is set up.
    const update = await run(home);
    expect(update.status).toBe(0);
    expect(calls(home).at(-1)).toBe("start");
  });

  it("in a terminal: asks before editing the profile, signs in once, starts in a repository", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish(recorder);
    const repo = join(home, "app");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const tty = join(home, "answers");
    writeFileSync(tty, "\n");
    const first = await run(home, [], { WARMBUILD_INTERACTIVE: "1", WARMBUILD_TTY: tty }, repo);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("Add " + join(home, ".local/bin") + " to PATH in " + join(home, ".zshrc") + "? [Y/n]");
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toContain('export PATH="' + join(home, ".local/bin") + ':$PATH"');
    expect(first.stdout).toContain("Open a new terminal");
    expect(calls(home)).toEqual(["login --check", "login", "start"]);
    // Again: no second profile line, no second sign-in.
    const again = await run(home, [], { WARMBUILD_INTERACTIVE: "1", WARMBUILD_TTY: tty }, repo);
    expect(again.status).toBe(0);
    expect(readFileSync(join(home, ".zshrc"), "utf8").match(/\.local\/bin/g)).toHaveLength(1);
    expect(calls(home).slice(3)).toEqual(["login --check", "start"]);

    const declined = mkdtempSync(join(tmpdir(), "wb-install-"));
    writeFileSync(join(declined, "answers"), "n\n");
    const no = await run(declined, [], { WARMBUILD_INTERACTIVE: "1", WARMBUILD_TTY: join(declined, "answers") });
    expect(no.status).toBe(0);
    expect(existsSync(join(declined, ".zshrc"))).toBe(false);
    expect(no.stdout).toContain("add it to PATH");
  });
});
