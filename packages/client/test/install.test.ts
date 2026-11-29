import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// install.sh (served by the web app, copied to the Action repository) against a local download.
const script = join(import.meta.dirname, "../../../apps/web/ui/public/install.sh");
const files = new Map<string, Uint8Array>();
let base: string;
const server = createServer((req, res) => {
  const body = files.get(req.url ?? "");
  res.writeHead(body === undefined ? 404 : 200);
  res.end(body ?? "");
});

// The binary install.sh picks on this machine (the tests pass WARMBUILD_ANY_OS).
const asset = `warmbuild-darwin-${process.arch}.gz`;
// A shell script stands in for the binary: install.sh only unpacks, checks and runs it.
const program = (body: string) => `#!/bin/sh\n${body}\n`;
const publish = (binary: string, checksumOf = binary) => {
  const sum = createHash("sha256").update(gzipSync(checksumOf)).digest("hex");
  files.set(`/${asset}`, gzipSync(binary));
  files.set(`/${asset}.sha256`, new TextEncoder().encode(`${sum}  ${asset}\n`));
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

// The commands install.sh may call, linked into a folder that has no `name` (node), as PATH.
const pathWithout = (name: string) => {
  const tools = mkdtempSync(join(tmpdir(), "wb-tools-"));
  const wanted = ["sh", "uname", "curl", "awk", "shasum", "sha256sum", "gzip", "mktemp", "rm",
    "mkdir", "chmod", "cp", "mv", "ln", "grep", "basename", "git", "cat", "dirname", "sysctl"];
  const dirs = (process.env.PATH ?? "").split(delimiter);
  for (const tool of wanted.filter((wantedTool) => wantedTool !== name)) {
    const found = dirs.map((dir) => join(dir, tool)).find(existsSync);
    if (found) symlinkSync(found, join(tools, tool));
  }
  return tools;
};

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("install.sh", () => {
  it("installs the checked binary as the command, and updates in place", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish(program('echo v1 "$@"'));
    const first = await run(home);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('export PATH="');
    const command = join(home, ".warmbuild/bin/warmbuild");
    expect(readFileSync(command, "utf8")).toBe(program('echo v1 "$@"'));
    expect(statSync(command).mode & 0o777).toBe(0o755);
    expect(execFileSync(command, ["status"], { encoding: "utf8" })).toBe("v1 status\n");
    publish(program("echo v2"));
    expect((await run(home)).status).toBe(0);
    expect(execFileSync(command, { encoding: "utf8" })).toBe("v2\n");
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });

  it("needs no Node.js, and replaces an older install's node wrapper and bundle", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    const bin = join(home, ".warmbuild/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "warmbuild.mjs"), "// the bundle of an older install");
    writeFileSync(join(bin, "warmbuild"), '#!/bin/sh\nexec node "$0.mjs" "$@"\n');
    publish(program("echo binary"));
    const r = await run(home, [], { PATH: pathWithout("node") });
    expect(r.status, r.stderr).toBe(0);
    expect(execFileSync(join(bin, "warmbuild"), { encoding: "utf8" })).toBe("binary\n");
    expect(existsSync(join(bin, "warmbuild.mjs"))).toBe(false);
  });

  it("links the command into ~/.local/bin, and needs no profile line when that is on PATH", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish(program("echo linked"));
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
    publish(program("echo latest"));
    const r = await run(home, [], { WARMBUILD_DOWNLOAD_URL: `${base}/unpublished`, WARMBUILD_LATEST_URL: base });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("is not published yet; installing the latest release");
    expect(execFileSync(join(home, ".warmbuild/bin/warmbuild"), { encoding: "utf8" })).toBe("latest\n");
    const none = await run(mkdtempSync(join(tmpdir(), "wb-install-")), [], { WARMBUILD_DOWNLOAD_URL: `${base}/unpublished`, WARMBUILD_LATEST_URL: `${base}/also-missing` });
    expect(none.status).toBe(1);
  });

  it("installs nothing when the checksum does not match", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish(program("echo tampered"), program("echo v1"));
    const r = await run(home);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("checksum mismatch");
    expect(existsSync(join(home, ".warmbuild/bin/warmbuild"))).toBe(false);
  });

  it("edits the shell profile only when asked, once", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish(program("echo v1"));
    expect((await run(home, ["--add-to-path"])).status).toBe(0);
    expect((await run(home, ["--add-to-path"])).status).toBe(0);
    const profile = readFileSync(join(home, ".zshrc"), "utf8");
    expect(profile.match(/\.local\/bin/g)).toHaveLength(1);
    expect((await run(home, ["--bogus"])).status).toBe(1);
  });

  // A binary that records how it was called: `login --check` succeeds once `login` ran.
  const recorder = program(`
    echo "$*" >> "$WARMBUILD_HOME/calls"
    if [ "$*" = "login --check" ]; then [ -f "$WARMBUILD_HOME/signed-in" ]; exit $?; fi
    if [ "$*" = "login" ]; then : > "$WARMBUILD_HOME/signed-in"; fi
    if [ "$*" = "start" ]; then echo "{}" > "$WARMBUILD_HOME/repos.json"; fi
    exit 0`);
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

  it("gives start the same profile choice as PATH: --add-to-path adds, --no-modify-path never", async () => {
    const home = mkdtempSync(join(tmpdir(), "wb-install-"));
    publish(recorder);
    const repo = join(home, "app");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    expect((await run(home, ["--add-to-path"], {}, repo)).status).toBe(0);
    expect(calls(home).at(-1)).toBe("start --add-to-profile");
    expect((await run(home, ["--no-modify-path"], {}, repo)).status).toBe(0);
    expect(calls(home).at(-1)).toBe("start --no-modify-profile");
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
