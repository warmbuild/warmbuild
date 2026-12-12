import { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { type DevPaths, launchdAgentPid, runningPid, xcconfigEnabled } from "./dev.ts";
import { exists } from "@warmbuild/core/files";
import { isAlive } from "@warmbuild/core/process-signals";
import { selftest } from "@warmbuild/cas/selftest";

// What `status` and `doctor` say about the cache server. On a busy Mac (load average in the
// hundreds) a healthy server can take longer to answer than either waits; a daemon that is alive,
// has pointed builds at its socket and has the socket open is running then, not off.

export type ServerState =
  // No daemon: builds run without the cache.
  | { readonly kind: "off" }
  // A daemon runs but has not pointed builds at its server yet (it is starting).
  | { readonly kind: "starting"; readonly pid: number }
  // The daemon serves builds, and its server did not answer within the time asked.
  | { readonly kind: "slow"; readonly pid: number }
  // The daemon serves builds, and its server answered.
  | { readonly kind: "answers"; readonly pid: number };

export type ServerKind = ServerState["kind"];

const OFF: ServerState = { kind: "off" };
const starting = (pid: number): ServerState => ({ kind: "starting", pid });

// Builds use the cache: the server answered, or is only slow to.
export const serves = (state: ServerState) => state.kind === "answers" || state.kind === "slow";

export const pidOf = (state: ServerState) => (state.kind === "off" ? undefined : state.pid);

// The process launchd runs for the LaunchAgent (macOS); undefined without one.
export type LaunchdPid = () => Effect.Effect<
  number | undefined,
  never,
  ChildProcessSpawner.ChildProcessSpawner
>;

export interface ServerStateOptions {
  // How long the server may take to answer.
  readonly timeoutMs: number;
  // Seams for tests.
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly launchdPid?: LaunchdPid;
}

const isMac = process.platform === "darwin";

const noLaunchdPid: LaunchdPid = () => Effect.succeed(undefined);

// The daemon's pid: from its pid file, else the process launchd runs for the LaunchAgent (the pid
// file can lag behind a daemon that is still booting on a busy Mac).
const daemonPid = (paths: DevPaths, launchdPid: LaunchdPid) =>
  Effect.gen(function* () {
    const fromFile = yield* runningPid(paths);
    if (fromFile !== undefined) return fromFile;
    const fromLaunchd = yield* launchdPid();
    if (fromLaunchd === undefined) return undefined;
    return (yield* isAlive(fromLaunchd)) ? fromLaunchd : undefined;
  });

const selftestWithin = (timeoutMs: number) => (socket: string) =>
  Effect.scoped(selftest(socket, timeoutMs));

// The daemon is alive and serving: whether its server answers decides only answers or slow.
const servingState = (paths: DevPaths, pid: number, options: ServerStateOptions) =>
  Effect.gen(function* () {
    const answers = options.answers ?? selftestWithin(options.timeoutMs);
    if (yield* answers(paths.socket)) return { kind: "answers", pid } satisfies ServerState;
    if (yield* exists(paths.socket)) return { kind: "slow", pid } satisfies ServerState;
    return { kind: "starting", pid } satisfies ServerState;
  });

export const serverState = Effect.fn("serverState")(function* (
  paths: DevPaths,
  options: ServerStateOptions,
) {
  const launchdPid = options.launchdPid ?? (isMac ? launchdAgentPid : noLaunchdPid);
  const pid = yield* daemonPid(paths, launchdPid);
  if (pid === undefined) return OFF;
  if (!(yield* xcconfigEnabled(paths))) return starting(pid);
  const state: ServerState = yield* servingState(paths, pid, options);
  return state;
});
