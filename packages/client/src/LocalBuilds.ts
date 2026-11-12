import { spawnSync } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import { worktreeOf } from "./Worktrees.ts";

// The xcodebuilds running on this Mac and the linked worktree each one builds, from `ps` and
// `lsof`: the daemon points /tmp/warmbuild/src at the newest one.

export interface RunningBuild {
  readonly pid: number;
  readonly cwd: string | undefined;
  readonly project: string | undefined;
}

// Splits a `ps` command line. Arguments with spaces cannot be told apart from two arguments there;
// such paths are not mapped anyway.
export const parseXcodebuild = (line: string): Omit<RunningBuild, "cwd"> | undefined => {
  const m = /^\s*(\d+)\s+(.*)$/.exec(line);
  if (!m) return undefined;
  const args = m[2]!.split(/\s+/);
  if (!/(^|\/)xcodebuild$/.test(args[0] ?? "")) return undefined;
  const arg = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  return { pid: Number(m[1]), project: arg("-workspace") ?? arg("-project") };
};

const cwdOf = (pid: number) => {
  const r = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 5_000 });
  return r.stdout
    ?.split("\n")
    .find((l) => l.startsWith("n/"))
    ?.slice(1);
};

export const runningXcodebuilds = (): Array<RunningBuild> => {
  const r = spawnSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", timeout: 5_000, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return [];
  const out: Array<RunningBuild> = [];
  for (const line of r.stdout.split("\n")) {
    const b = parseXcodebuild(line);
    if (b) out.push({ ...b, cwd: cwdOf(b.pid) });
  }
  return out;
};

// The checkout a running build belongs to, among the linked worktrees.
export const worktreeOfBuild = (b: Pick<RunningBuild, "cwd" | "project">, worktrees: ReadonlyArray<string>) => {
  if (!b.cwd) return undefined;
  const at = b.project ? (isAbsolute(b.project) ? b.project : resolve(b.cwd, b.project)) : b.cwd;
  return worktreeOf(at, worktrees);
};
