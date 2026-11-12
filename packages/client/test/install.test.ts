import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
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
const run = (home: string, args: Array<string> = [], env: Record<string, string> = {}) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("sh", [script, ...args], {
      env: { PATH: process.env.PATH ?? "", HOME: home, WARMBUILD_HOME: join(home, ".warmbuild"), WARMBUILD_DOWNLOAD_URL: base, WARMBUILD_ANY_OS: "1", ...env },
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
    expect(profile.match(/\.warmbuild\/bin/g)).toHaveLength(1);
    expect((await run(home, ["--bogus"])).status).toBe(1);
  });
});
