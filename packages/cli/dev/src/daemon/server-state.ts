import { Effect } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { type DevPaths } from "../dev.ts";
import { launchdAgentPid } from "../launch-agent.ts";
import { runningPid } from "./state.ts";
import { xcconfigEnabled } from "../dev-xcconfig.ts";
import { exists } from "@warmbuild/core/files";
import { isAlive } from "@warmbuild/core/process/signals";
import { selftest } from "@warmbuild/cas/selftest";

export type ServerState =
  | { readonly kind: "off" }
  | { readonly kind: "starting"; readonly pid: number }
  | { readonly kind: "slow"; readonly pid: number }
  | { readonly kind: "answers"; readonly pid: number };

export type ServerKind = ServerState["kind"];

const OFF: ServerState = { kind: "off" };
const starting = (pid: number): ServerState => ({ kind: "starting", pid });

export const serves = (state: ServerState) => state.kind === "answers" || state.kind === "slow";

export const pidOf = (state: ServerState) => (state.kind === "off" ? undefined : state.pid);

export type LaunchdPid = () => Effect.Effect<
  number | undefined,
  never,
  ChildProcessSpawner.ChildProcessSpawner
>;

export interface ServerStateOptions {
  readonly timeoutMs: number;
  readonly answers?: (socket: string) => Effect.Effect<boolean>;
  readonly launchdPid?: LaunchdPid;
}

const isMac = process.platform === "darwin";

const noLaunchdPid: LaunchdPid = () => Effect.succeed(undefined);

// The pid file can lag behind a daemon that is still booting on a busy Mac.
const daemonPid = (paths: DevPaths, launchdPid: LaunchdPid) =>
  Effect.gen(function* () {
    const fromFile = yield* runningPid(paths);
    if (fromFile !== undefined) return fromFile;
    const fromLaunchd = yield* launchdPid();
    if (fromLaunchd === undefined) return undefined;
    const alive = yield* isAlive(fromLaunchd);
    return alive ? fromLaunchd : undefined;
  });

const selftestWithin = (timeoutMs: number) => (socket: string) =>
  Effect.scoped(selftest(socket, timeoutMs));

const servingState = (paths: DevPaths, pid: number, options: ServerStateOptions) =>
  Effect.gen(function* () {
    const answers = options.answers ?? selftestWithin(options.timeoutMs);
    const answering = yield* answers(paths.socket);
    if (answering) return { kind: "answers", pid } satisfies ServerState;
    const socketExists = yield* exists(paths.socket);
    if (socketExists) return { kind: "slow", pid } satisfies ServerState;
    return { kind: "starting", pid } satisfies ServerState;
  });

export const serverState = Effect.fn("serverState")(function* (
  paths: DevPaths,
  options: ServerStateOptions,
) {
  const launchdPid = options.launchdPid ?? (isMac ? launchdAgentPid : noLaunchdPid);
  const pid = yield* daemonPid(paths, launchdPid);
  if (pid === undefined) return OFF;
  const enabled = yield* xcconfigEnabled(paths);
  if (!enabled) return starting(pid);
  const state: ServerState = yield* servingState(paths, pid, options);
  return state;
});
