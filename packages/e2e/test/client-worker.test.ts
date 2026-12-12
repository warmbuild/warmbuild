// The built client against the cache API Worker running in Miniflare: a writer fills the cache
// through the gRPC socket, a fresh reader on an empty directory gets every entry back, and a
// crashed server is restarted by its supervisor.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import * as loader from "@grpc/proto-loader";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "cli/bin/dist/warmbuild.mjs");
const protos = join(root, "cli/cas/src/protos");
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

let mf: Miniflare;
let url: string;

const writerToken = "wbt_e2e_writer";
const readerToken = "wbt_e2e_reader";

beforeAll(async () => {
  const bundle = await build({
    entryPoints: [join(root, "apps/cache-api/src/worker.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2023",
    external: ["cloudflare:*", "node:*"],
    conditions: ["workerd", "worker", "import"],
    mainFields: ["module", "main"],
    write: false,
  });
  mf = new Miniflare({
    modules: true,
    script: bundle.outputFiles[0]!.text,
    compatibilityDate: "2026-07-01",
    compatibilityFlags: ["nodejs_compat"],
    r2Buckets: ["STORE_ENAM"],
    d1Databases: ["DB"],
    bindings: { STAGE: "e2e", SESSION_SECRET: "e2e-session-secret-0123456789abcdef" },
    port: 0,
    host: "127.0.0.1",
  });
  url = (await mf.ready).toString().replace(/\/$/, "");
  const db = await mf.getD1Database("DB");
  const migrations = join(root, "migrations");
  for (const file of readdirSync(migrations).sort()) {
    const sql = readFileSync(join(migrations, file), "utf8");
    for (const statement of sql
      .split(/;\s*$/m)
      .map((s) => s.replace(/--.*$/gm, "").trim())
      .filter(Boolean)) {
      await db.prepare(statement).run();
    }
  }
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO tenants (id, login, account_type, status, created_at, updated_at) VALUES ('77', 'acme', 'Organization', 'approved', ?, ?)",
    )
    .bind(now, now)
    .run();
  await db
    .prepare("INSERT INTO users (id, login, created_at, last_login_at) VALUES ('1', 'alice', ?, ?)")
    .bind(now, now)
    .run();
  for (const [token, write] of [
    [writerToken, 1],
    [readerToken, 0],
  ] as const) {
    await db
      .prepare(
        "INSERT INTO api_tokens (id, tenant_id, user_id, name, hash, can_write, created_at) VALUES (?, '77', '1', ?, ?, ?, ?)",
      )
      .bind(token, token, sha(token), write, now)
      .run();
  }
});

afterAll(async () => {
  await mf?.dispose();
});

const options = {
  keepCase: false,
  longs: String,
  enums: Number,
  defaults: true,
  oneofs: true,
} as const;
const casPkg = (
  grpc.loadPackageDefinition(
    loader.loadSync(join(protos, "compilation_caching_cas.proto"), options),
  ) as any
).compilation_cache_service.cas.v1;
const kvPkg = (
  grpc.loadPackageDefinition(
    loader.loadSync(join(protos, "compilation_caching_kv.proto"), options),
  ) as any
).compilation_cache_service.keyvalue.v1;

const xcode = (socket: string) => {
  const cas = new casPkg.CASDBService(`unix://${socket}`, grpc.credentials.createInsecure());
  const kv = new kvPkg.KeyValueDB(`unix://${socket}`, grpc.credentials.createInsecure());
  const call = (client: any, method: string, request: unknown) =>
    new Promise<any>((resolve, reject) =>
      client[method](request, (e: unknown, r: unknown) => (e ? reject(e) : resolve(r))),
    );
  return {
    save: (data: Buffer) => call(cas, "Save", { data: { blob: { data } } }),
    put: (data: Buffer, refs: Array<Buffer>) =>
      call(cas, "Put", { data: { blob: { data }, references: refs.map((id) => ({ id })) } }),
    get: (id: Buffer, writeToDisk = false) => call(cas, "Get", { casId: { id }, writeToDisk }),
    load: (id: Buffer, writeToDisk = false) => call(cas, "Load", { casId: { id }, writeToDisk }),
    getValue: (key: string) => call(kv, "GetValue", { key: Buffer.from(key) }),
    putValue: (key: string, entries: Record<string, Buffer>) =>
      call(kv, "PutValue", { key: Buffer.from(key), value: { entries } }),
    close: () => {
      cas.close();
      kv.close();
    },
  };
};

const startServer = (token: string) => {
  const home = mkdtempSync(join(tmpdir(), "warmbuild-e2e-"));
  const paths = {
    socket: join(home, "s.sock"),
    dir: join(home, "store"),
    stats: join(home, "stats.json"),
    pid: join(home, "pid"),
    log: join(home, "log"),
  };
  const args = [
    "--socket",
    paths.socket,
    "--dir",
    paths.dir,
    "--url",
    url,
    "--stats",
    paths.stats,
    "--pid",
    paths.pid,
    "--log",
    paths.log,
  ];
  // Only what the client needs: the test runner's own variables (NODE_OPTIONS and the like) must not
  // reach the server processes.
  const env = { PATH: process.env.PATH ?? "", HOME: home, WARMBUILD_TOKEN: token };
  const started = spawnSync(process.execPath, [cli, "start", ...args], { env, encoding: "utf8" });
  if (started.status !== 0)
    throw new Error(`start failed: ${started.stderr}\n${readFileSync(paths.log, "utf8")}`);
  return {
    ...paths,
    stop: () => execFileSync(process.execPath, [cli, "stop", "--pid", paths.pid], { env }),
    stats: () => JSON.parse(readFileSync(paths.stats, "utf8")) as Record<string, number>,
    log: () => readFileSync(paths.log, "utf8"),
  };
};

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
    // A read-only build keeps its own writes locally and reads them back.
    const mine = await r.save(Buffer.from("reader's own output"));
    expect((await r.load(mine.casId.id)).outcome).toBe(2);
    expect((await r.getValue("never written")).outcome).toBe(1);
    r.close();
    reader.stop();
    const read = reader.stats();
    expect(read.kvRemoteHits).toBe(ACTIONS);
    expect(read.kvMisses).toBe(1);
    expect(read.casMisses).toBe(0);
    // Every entry and the missing one are read, and each entry's objects after it.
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
    const main = spawnSync(process.execPath, [join(root, "action/main.mjs")], {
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
      `CLANG_OTHER_PREFIX_MAPPINGS = $(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp $(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products $(MODULE_CACHE_DIR)=/tmp/warmbuild/derived/root/ModuleCache.noindex $(WARMBUILD_DERIVED_DATA)=/tmp/warmbuild/derived/root ${temp}=/tmp/warmbuild/src`,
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
    const post = spawnSync(process.execPath, [join(root, "action/post.mjs")], {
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
    const main = spawnSync(process.execPath, [join(root, "action/main.mjs")], {
      env,
      encoding: "utf8",
    });
    expect(main.status).toBe(0);
    expect(main.stdout).toContain("building without the cache");
    expect(readFileSync(files.GITHUB_OUTPUT!, "utf8")).toContain("enabled=false");
    expect(readFileSync(files.GITHUB_ENV!, "utf8")).toBe("");
  });
});

describe("analytics commands against the cache API Worker", () => {
  const report = (sha: string, xcode: string, hits: number, misses: number) => ({
    version: 1,
    job: {
      workflow: "iOS",
      job: "app",
      runId: sha,
      runAttempt: 1,
      sha,
      ref: "refs/heads/main",
      event: "push",
      pr: null,
      runner: "macOS ARM64",
      xcode,
    },
    startedAt: 1_800_000_000_000,
    finishedAt: 1_800_000_300_000,
    cache: { hits, misses, bytesDown: 0, bytesUp: 0 },
    builds: [
      {
        title: "Build",
        startedAt: 1_800_000_000_000,
        wallMs: 200_000,
        status: "succeeded",
        categories: { compile: { tasks: 1, taskMs: 1000, wallMs: 1000, soleMs: 0, shareMs: 0 } },
        rules: [],
        targets: [
          {
            name: "App",
            tasks: 4,
            taskMs: 2000,
            compileMs: 1500,
            cacheHits: hits,
            cacheMisses: misses,
          },
        ],
        slowTasks: [],
        cacheHits: hits,
        cacheMisses: misses,
      },
    ],
    tests: [],
    catalogs: [],
    cars: [],
    problems: [],
  });

  const cliJson = async (...args: Array<string>) => {
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: mkdtempSync(join(tmpdir(), "wb-analytics-")),
      WARMBUILD_TOKEN: readerToken,
    };
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [cli, ...args, "--repo", "acme/app", "--url", url, "--json"],
      { env },
    );
    return JSON.parse(stdout);
  };

  it("reads builds, one report and a target's history with a read-only token", async () => {
    const db = await mf.getD1Database("DB");
    let at = Date.now() - 10_000;
    for (const [sha, xcode, hits, misses] of [
      ["aaa", "27.2", 50, 0],
      ["bbb", "27.3", 5, 45],
    ] as const) {
      const r = report(sha, xcode, hits, misses);
      at += 1000;
      await db
        .prepare(
          "INSERT INTO ci_reports (tenant_id, repository, ref, build, job, sha, event, pr, started_at, wall_ms, data, created_at) VALUES ('77', 'acme/app', ?, ?, 'app', ?, 'push', NULL, ?, 300000, ?, ?)",
        )
        .bind(r.job.ref, `acme/app/${sha}/1`, sha, r.startedAt, JSON.stringify(r), at)
        .run();
    }
    const jobs = await cliJson("builds");
    expect(jobs.map((j: { sha: string }) => j.sha)).toEqual(["bbb", "aaa"]);
    const latest = await cliJson("report");
    expect(latest.report.job.sha).toBe("bbb");
    expect(latest.view.targets[0]).toMatchObject({ name: "App", cacheHits: 5, cacheMisses: 45 });
    const why = await cliJson("why-miss", "App");
    expect(why.changed.map((c: { field: string }) => c.field)).toEqual(["xcode", "sha"]);
    // Without a target: the newest job's costliest missing target, as the MCP tool picks it.
    const picked = await cliJson("why-miss");
    expect(picked.target).toBe("App");
    expect(picked.candidates.map((c: { name: string }) => c.name)).toEqual(["App"]);
    const findings = await cliJson("findings");
    expect(findings.repository).toBe("acme/app");
    const insights = await cliJson("insights");
    expect(insights.repository).toBe("acme/app");
    // tests takes --repo owner/name too with --slow, --flaky or --failing, as the skill says.
    expect(await cliJson("tests", "--flaky")).toEqual([]);
  });
});
