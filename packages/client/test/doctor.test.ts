import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { devPaths, linkRepo, seenBuildsPath, writeXcconfig } from "../src/Dev.ts";
import { diagnose, firstProblem, inTmp, lowHitRate, xcodeBuild, xcodeLabel } from "../src/Doctor.ts";
import { INCLUDE_LINE } from "../src/ProjectInclude.ts";
import { compareVersions, readUpdateState, update, updateDue } from "../src/Update.ts";
import { VERSION } from "../src/Version.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-doctor-")));
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();

const app = (files: Record<string, string> = { "project.yml": "name: App\n" }) => {
  const dir = join(temp(), "app");
  mkdirSync(dir);
  git(dir, "init", "-q");
  for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, rel), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "one");
  return dir;
};

const byId = (checks: ReadonlyArray<{ id: string }>, id: string) => checks.find((c) => c.id === id) as { id: string; ok: boolean; detail: string; fix?: string; skipped?: boolean } | undefined;

describe("doctor", () => {
  it("names what stops the cache, each with its fix", async () => {
    const paths = devPaths(temp());
    const dir = app();
    const checks = await diagnose({ paths, cwd: dir, network: false, env: {}, answers: async () => false, xcodeDerivedData: () => undefined });
    expect(byId(checks, "server")).toMatchObject({ ok: false, fix: expect.stringContaining("warmbuild start") });
    expect(byId(checks, "linked")).toMatchObject({ ok: false });
    expect(byId(checks, "xcconfig")).toMatchObject({ ok: false, fix: expect.stringContaining("--add-include") });
    expect(firstProblem(checks)?.id).toBe("server");
  });

  it("finds DerivedData under /tmp and builds that did not use the xcconfig", async () => {
    const paths = devPaths(temp());
    const dir = app();
    linkRepo(paths, dir);
    writeXcconfig(paths, true);
    const now = Date.now();
    writeFileSync(
      seenBuildsPath(paths),
      JSON.stringify([
        { pid: 1, worktree: dir, derivedData: "/private/tmp/dd", xcconfigEnv: true, startedAt: now - 60_000, endedAt: now - 50_000, asked: true },
        { pid: 2, worktree: dir, xcconfigEnv: false, startedAt: now - 40_000, endedAt: now - 30_000, asked: false },
      ]),
    );
    const checks = await diagnose({ paths, cwd: dir, network: false, env: { XCODE_XCCONFIG_FILE: paths.xcconfig }, answers: async () => true, xcodeDerivedData: () => undefined });
    expect(byId(checks, "derived-data")).toMatchObject({ ok: false, detail: expect.stringContaining("/private/tmp/dd") });
    expect(byId(checks, "xcconfig")).toMatchObject({ ok: false, detail: expect.stringContaining("did not use the Warmbuild xcconfig") });
    // With the include line in the project, this shell needs no variable.
    writeFileSync(join(dir, "Warmbuild.xcconfig"), `${INCLUDE_LINE}\n`);
    writeFileSync(seenBuildsPath(paths), "[]");
    const fixed = await diagnose({ paths, cwd: dir, network: false, env: {}, answers: async () => true, xcodeDerivedData: () => "/tmp/DD" });
    expect(byId(fixed, "xcconfig")).toMatchObject({ ok: true });
    expect(byId(fixed, "derived-data")).toMatchObject({ ok: false, fix: expect.stringContaining("Derived Data: Default") });
  });

  it("an include does not reach Swift package targets: xcodebuild still needs XCODE_XCCONFIG_FILE", async () => {
    const paths = devPaths(temp());
    const dir = app({ "project.yml": "name: App\nconfigFiles:\n  Debug: Warmbuild.xcconfig\npackages:\n  Core:\n    path: Core\n", "Warmbuild.xcconfig": `${INCLUDE_LINE}\n` });
    linkRepo(paths, dir);
    writeXcconfig(paths, true);
    const bare = await diagnose({ paths, cwd: dir, network: false, env: {}, answers: async () => true, xcodeDerivedData: () => undefined });
    expect(byId(bare, "xcconfig")).toMatchObject({ ok: false, detail: expect.stringContaining("Swift packages (Core)"), fix: expect.stringContaining("export XCODE_XCCONFIG_FILE") });
    expect(byId(bare, "mapped")).toMatchObject({ ok: true });
    const env = { XCODE_XCCONFIG_FILE: paths.xcconfig };
    expect(byId(await diagnose({ paths, cwd: dir, network: false, env, answers: async () => true, xcodeDerivedData: () => undefined }), "xcconfig")).toMatchObject({ ok: true });
    // The shell has it now, but the last build here ran without it.
    const now = Date.now();
    writeFileSync(seenBuildsPath(paths), JSON.stringify([{ pid: 3, worktree: dir, xcconfigEnv: false, startedAt: now - 40_000, endedAt: now - 30_000, asked: true }]));
    const last = await diagnose({ paths, cwd: dir, network: false, env, answers: async () => true, xcodeDerivedData: () => undefined });
    expect(byId(last, "xcconfig")).toMatchObject({ ok: false, detail: expect.stringContaining("its Swift packages (Core) did not") });
  });

  it("compares Xcode and the commit with CI's last fill", async () => {
    const paths = devPaths(temp());
    const dir = app();
    const fillSha = git(dir, "rev-parse", "HEAD");
    git(dir, "remote", "add", "origin", "git@github.com:acme/app.git");
    git(dir, "commit", "-q", "--allow-empty", "-m", "two");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    linkRepo(paths, dir);
    const fill = { id: 7, sha: fillSha, ref: "refs/heads/main", createdAt: Date.now() - 3600_000, xcode: "Xcode 26.1 Build version 17B55" };
    const checks = await diagnose({
      paths,
      cwd: dir,
      network: true,
      env: {},
      answers: async () => true,
      xcodeDerivedData: () => undefined,
      xcode: () => "Xcode 27.1 Build version 18A10",
      latest: async () => VERSION,
      ci: async () => fill,
      account: { tenant: "acme", expiresAt: Date.now() + 86_400_000 },
    });
    expect(byId(checks, "xcode")).toMatchObject({ ok: false, detail: expect.stringContaining("Xcode 26.1 (17B55)") });
    expect(byId(checks, "ci")).toMatchObject({ ok: false, detail: expect.stringContaining("1 newer commit") });
    expect(byId(checks, "version")).toMatchObject({ ok: true });
    const none = await diagnose({ paths, cwd: dir, network: true, env: {}, answers: async () => true, xcodeDerivedData: () => undefined, latest: async () => "99.0.0", ci: async () => undefined, account: { tenant: "acme", expiresAt: Date.now() + 86_400_000 } });
    expect(byId(none, "ci")).toMatchObject({ ok: false, fix: expect.stringContaining("warmbuild/action@v1") });
    expect(byId(none, "version")).toMatchObject({ ok: false, fix: "warmbuild update" });
  });

  it("helpers", () => {
    expect(inTmp("/private/tmp/x")).toBe(true);
    expect(inTmp("/tmp")).toBe(true);
    expect(inTmp("/Users/a/tmpdir")).toBe(false);
    expect(xcodeBuild("Xcode 26.1 Build version 17B55")).toBe("17B55");
    expect(xcodeLabel("Xcode 26.1 Build version 17B55")).toBe("Xcode 26.1 (17B55)");
    expect(lowHitRate(3, 97)).toBe(true);
    expect(lowHitRate(3, 7)).toBe(false);
    expect(lowHitRate(90, 10)).toBe(false);
  });
});

describe("self-update", () => {
  const release = (version: string, bundle: string, checksumOf = bundle) => {
    const files = new Map<string, string>([
      [`/r/download/v${version}/warmbuild.mjs`, bundle],
      [`/r/download/v${version}/warmbuild.mjs.sha256`, `${createHash("sha256").update(checksumOf).digest("hex")}  warmbuild.mjs\n`],
    ]);
    return (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path === "/r/latest") return new Response(null, { status: 302, headers: { location: `https://example.test/r/tag/v${version}` } });
      const body = files.get(path);
      return new Response(body ?? "", { status: body === undefined ? 404 : 200 });
    }) as typeof fetch;
  };

  it("installs a newer release after checking its SHA-256, and nothing otherwise", async () => {
    const paths = devPaths(temp());
    mkdirSync(paths.bin, { recursive: true });
    writeFileSync(paths.bundle, "old");
    const releases = "https://example.test/r";
    expect(await update(paths, { current: "1.10.0", fetch: release("1.10.0", "same"), releases })).toEqual({ kind: "current", version: "1.10.0", latest: "1.10.0" });
    expect(readFileSync(paths.bundle, "utf8")).toBe("old");
    await expect(update(paths, { current: "1.10.0", fetch: release("1.11.0", "evil", "good"), releases })).rejects.toThrow("checksum mismatch");
    expect(readFileSync(paths.bundle, "utf8")).toBe("old");
    expect(readUpdateState(paths)?.error).toContain("checksum mismatch");
    expect(await update(paths, { current: "1.10.0", fetch: release("1.11.0", "new"), releases })).toMatchObject({ kind: "installed", from: "1.10.0", to: "1.11.0" });
    expect(readFileSync(paths.bundle, "utf8")).toBe("new");
    // Never back to an older one.
    expect((await update(paths, { current: "1.11.0", fetch: release("1.10.0", "older"), releases })).kind).toBe("current");
  });

  it("checks once a day, an hour after a failure", async () => {
    const paths = devPaths(temp());
    expect(updateDue(paths, 1_000)).toBe(true);
    await update(paths, { current: "1.0.0", fetch: release("1.0.0", "x"), releases: "https://example.test/r", now: 1_000 });
    expect(updateDue(paths, 1_000 + 3600_000)).toBe(false);
    expect(updateDue(paths, 1_000 + 24 * 3600_000)).toBe(true);
    await update(paths, { current: "1.0.0", fetch: (async () => new Response("", { status: 500 })) as typeof fetch, releases: "https://example.test/r", now: 1_000 }).catch(() => undefined);
    expect(updateDue(paths, 1_000 + 3600_000)).toBe(true);
    expect(compareVersions("1.10.0", "1.9.1")).toBeGreaterThan(0);
  });
});
