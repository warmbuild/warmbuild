import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cli, readerToken, root, startCacheWorker, writerToken } from "./cache-worker.ts";
import { startWarmbuildServer } from "./warmbuild-server.ts";
import { xcode } from "./xcode-client.ts";

let mf: Miniflare;
let url: string;

beforeAll(async () => {
  ({ mf, url } = await startCacheWorker());
});

afterAll(async () => {
  await mf?.dispose();
});

const startServer = (token: string) => startWarmbuildServer(url, token);

const ACTIONS = 40;

describe("client against the cache API Worker", () => {
  it("fills as a writer, then serves a fresh reader with no misses", async () => {
    const writer = startServer(writerToken);
    const w = xcode(writer.socket);
    const big = Buffer.alloc(3 << 20, 7);
    const roots: Array<Buffer> = [];
    for (let i = 0; i < ACTIONS; i++) {
      const leaf = await w.save(Buffer.from(`object file ${i}`));
      const diag = await w.save(i === 0 ? big : Buffer.from(`diagnostics ${i}`));
      const root = await w.put(Buffer.from(`result ${i}`), [leaf.casId.id, diag.casId.id]);
      roots.push(root.casId.id);
      await w.putValue(`action ${i}`, { value: root.casId.id });
    }
    w.close();
    writer.stop();
    const written = writer.stats();
    expect(written.lostWrites).toBe(0);

    const reader = startServer(readerToken);
    const r = xcode(reader.socket);
    const loadedFiles: Array<string> = [];
    for (let i = 0; i < ACTIONS; i++) {
      const value = await r.getValue(`action ${i}`);
      expect(value.outcome).toBe(2);
      const root = await r.get(Buffer.from(value.value.entries.value));
      expect(root.outcome).toBe(2);
      expect(Buffer.from(root.data.blob.data).toString()).toBe(`result ${i}`);
      for (const ref of root.data.references) {
        const loaded = await r.load(Buffer.from(ref.id), true);
        expect(loaded.outcome).toBe(2);
        if (loaded.data.blob.contents === "filePath") loadedFiles.push(loaded.data.blob.filePath);
      }
    }
    // Only the 3 MiB blob is over the server's 1 MiB threshold for answering with a file.
    expect(loadedFiles).toHaveLength(1);
    expect(readFileSync(loadedFiles[0]!).equals(big)).toBe(true);
    const mine = await r.save(Buffer.from("reader's own output"));
    expect((await r.load(mine.casId.id)).outcome).toBe(2);
    expect((await r.getValue("never written")).outcome).toBe(1);
    r.close();
    reader.stop();
    const read = reader.stats();
    expect(read.kvRemoteHits).toBe(ACTIONS);
    expect(read.kvMisses).toBe(1);
    expect(read.casMisses).toBe(0);
    expect(read.remoteReads).toBeGreaterThan(ACTIONS + 1);
    expect(read.remoteWrites).toBe(0);
  });

  it("restarts a crashed server and keeps its local tier", async () => {
    const server = startServer(readerToken);
    let x = xcode(server.socket);
    const saved = await x.save(Buffer.from("kept across a crash"));
    x.close();
    const children = execFileSync("pgrep", ["-f", `serve --socket ${server.socket}`], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    for (const pid of children) process.kill(Number(pid), "SIGKILL");
    const deadline = Date.now() + 15_000;
    let back = false;
    while (Date.now() < deadline && !back) {
      await new Promise((r) => setTimeout(r, 300));
      back = spawnSync(process.execPath, [cli, "selftest", "--socket", server.socket]).status === 0;
    }
    expect(back).toBe(true);
    x = xcode(server.socket);
    expect((await x.load(saved.casId.id)).outcome).toBe(2);
    x.close();
    server.stop();
    expect(server.log()).toContain("restart 1/");
  });

  it("builds on when the service refuses the account", async () => {
    const server = startServer("wbt_unknown");
    const x = xcode(server.socket);
    expect((await x.getValue("anything")).outcome).toBe(1);
    const saved = await x.save(Buffer.from("local only"));
    expect((await x.load(saved.casId.id)).outcome).toBe(2);
    x.close();
    server.stop();
  });

  it("runs as the GitHub Action: main starts the server and exports the settings, post stops it", async () => {
    const temp = mkdtempSync(join(tmpdir(), "wb-act-"));
    const files = Object.fromEntries(
      ["GITHUB_OUTPUT", "GITHUB_STATE", "GITHUB_ENV", "GITHUB_STEP_SUMMARY"].map((f) => [
        f,
        join(temp, f),
      ]),
    );
    for (const f of Object.values(files)) writeFileSync(f, "");
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: temp,
      RUNNER_TEMP: temp,
      GITHUB_WORKSPACE: temp,
      INPUT_URL: url,
      INPUT_TOKEN: writerToken,
      ...files,
    };
    const main = spawnSync(process.execPath, [join(root, "apps/action/src/main.mjs")], {
      env,
      encoding: "utf8",
    });
    expect(main.status).toBe(0);
    expect(main.stdout).toContain(`::add-mask::${writerToken}`);
    const lines = (f: string) =>
      Object.fromEntries(
        readFileSync(files[f]!, "utf8")
          .trim()
          .split("\n")
          .map((l) => l.split(/=(.*)/s).slice(0, 2)),
      );
    expect(lines("GITHUB_OUTPUT").enabled).toBe("true");
    const xcconfig = readFileSync(lines("GITHUB_ENV").XCODE_XCCONFIG_FILE!, "utf8");
    expect(xcconfig).toContain(
      "WARMBUILD_SWIFT_MAPS_all = $(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp",
    );
    expect(xcconfig).toContain(
      "SWIFT_OTHER_PREFIX_MAPPINGS = $(WARMBUILD_SWIFT_MAPS_$(WARMBUILD_SWIFT_MAPS_KIND))",
    );
    expect(xcconfig).toContain(
      `CLANG_OTHER_PREFIX_MAPPINGS = $(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp $(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products $(MODULE_CACHE_DIR)=/tmp/warmbuild/derived/root/ModuleCache.noindex $(OBJROOT)=/tmp/warmbuild/derived/objects $(WARMBUILD_DERIVED_DATA)=/tmp/warmbuild/derived/root ${temp}=/tmp/warmbuild/src`,
    );
    expect(xcconfig).toContain(
      "WARMBUILD_DERIVED_DATA = $(WARMBUILD_DERIVED_DATA_RAW:standardizepath)",
    );
    expect(xcconfig).toContain("SWIFT_ENABLE_PROJECT_PREFIX_MAPPING = NO");
    expect(readlinkSync("/tmp/warmbuild/src")).toBe(temp);
    const socket = /COMPILATION_CACHE_REMOTE_SERVICE_PATH = (.*)/.exec(xcconfig)![1]!;

    const x = xcode(socket);
    const object = await x.save(Buffer.from("from the action"));
    await x.putValue("action key", { value: object.casId.id });
    x.close();

    const state = Object.fromEntries(
      Object.entries(lines("GITHUB_STATE")).map(([k, v]) => [`STATE_${k}`, v]),
    );
    const post = spawnSync(process.execPath, [join(root, "apps/action/src/post.mjs")], {
      env: { ...env, ...state },
      encoding: "utf8",
    });
    expect(post.status).toBe(0);
    expect(readFileSync(files.GITHUB_STEP_SUMMARY!, "utf8")).toContain(
      "### [Warmbuild](https://warmbuild.dev/)",
    );
    expect(JSON.parse(readFileSync(lines("GITHUB_OUTPUT").stats!, "utf8")).remoteWrites).toBe(2);
  });

  it("the Action leaves the build alone when the server cannot start", () => {
    const temp = mkdtempSync(join(tmpdir(), "wb-act-"));
    const files = Object.fromEntries(
      ["GITHUB_OUTPUT", "GITHUB_STATE", "GITHUB_ENV"].map((f) => [f, join(temp, f)]),
    );
    for (const f of Object.values(files)) writeFileSync(f, "");
    // A directory where the store should go makes the server fail on every start.
    writeFileSync(join(temp, "warmbuild"), "not a directory");
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: temp,
      RUNNER_TEMP: temp,
      INPUT_URL: url,
      ...files,
    };
    const main = spawnSync(process.execPath, [join(root, "apps/action/src/main.mjs")], {
      env,
      encoding: "utf8",
    });
    expect(main.status).toBe(0);
    expect(main.stdout).toContain("building without the cache");
    expect(readFileSync(files.GITHUB_OUTPUT!, "utf8")).toContain("enabled=false");
    expect(readFileSync(files.GITHUB_ENV!, "utf8")).toBe("");
  });
});
