import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "./cache-worker.ts";

export const startWarmbuildServer = (url: string, token: string) => {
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
  // The test runner's own variables (NODE_OPTIONS and the like) must not reach the servers.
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
