import { homedir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { home as homeVariable, warmbuildHome } from "@warmbuild/core/environment-variables";
import { type ProgramKind, programKind } from "@warmbuild/core/program";
import { AGENT_LABEL } from "./launch-agent.ts";

export { closedBuild, IDLE_MS, type LastBuild, readLastBuild } from "./build-tracking.ts";
export { summarize, track, type Tracker, writeLastBuild } from "./build-tracking.ts";
export { daemonReady, ownsPidFile, readMode, readRunningHash, runningPid } from "./daemon-state.ts";
export { writeMode, writeReady, writeRunningHash } from "./daemon-state.ts";
export { readConfig, updateConfig } from "./dev-config.ts";
export { writeXcconfig, xcconfigEnabled, xcconfigText } from "./dev-xcconfig.ts";
export { AGENT_LABEL, guiDomain, launchAgentPlist, launchctl } from "./launch-agent.ts";
export { launchdAgentPid } from "./launch-agent.ts";
export { gitCheckout, linkRepo, readRepos } from "./linked-repos.ts";
export { linkedWorktrees, type ProjectScans, readProjects } from "./linked-worktrees.ts";
export { scanLinked, writeLinked } from "./linked-worktrees.ts";
export { install, launcher, programHash, stableNode } from "./program-install.ts";
export { readSeenBuilds, type SeenBuild, writeSeenBuilds } from "./seen-builds.ts";
export { readStats, readWorktreeBuilds, type SlotTracker, trackSlots } from "./slot-tracking.ts";
export { type WorktreeBuild, writeWorktreeBuilds } from "./slot-tracking.ts";
export { assignSlots, readSlots, SLOTS, slotSockets, type SlotTable } from "./worktree-slots.ts";

export const devHome: Effect.Effect<string> = Effect.map(
  warmbuildHome,
  (home) => home ?? join(homedir(), ".warmbuild"),
);

// Unix socket paths are limited to about 104 bytes; the slot sockets add "/63.sock".
const MAX_SOCKET_PATH = 100;
const MAX_SLOTS_DIR = 90;

const userTag = () => process.getuid?.() ?? "user";

export const devPaths = (home: string, kind: ProgramKind = programKind) => {
  const socket = join(home, "warmbuild.sock");
  const slots = join(home, "s");
  const command = join(home, "bin", "warmbuild");
  const bundle = join(home, "bin", "warmbuild.mjs");
  return {
    home,
    bin: join(home, "bin"),
    kind,
    program: kind === "binary" ? command : bundle,
    bundle,
    command,
    socket: socket.length < MAX_SOCKET_PATH ? socket : `/tmp/warmbuild-${userTag()}.sock`,
    slots: slots.length < MAX_SLOTS_DIR ? slots : `/tmp/warmbuild-${userTag()}-s`,
    slotTable: join(home, "slots.json"),
    worktreeBuilds: join(home, "worktree-builds.json"),
    store: join(home, "store"),
    cas: join(home, "cas"),
    xcconfig: join(home, "warmbuild.xcconfig"),
    stats: join(home, "stats.json"),
    lastBuild: join(home, "last-build.json"),
    pid: join(home, "warmbuild.pid"),
    log: join(home, "warmbuild.log"),
    mode: join(home, "mode.json"),
    running: join(home, "running.json"),
    ready: join(home, "ready.json"),
    repos: join(home, "repos.json"),
    projects: join(home, "projects.json"),
    linked: join(home, "linked.json"),
    config: join(home, "config.json"),
  };
};
export type DevPaths = ReturnType<typeof devPaths>;

export const currentDevPaths: Effect.Effect<DevPaths> = Effect.map(devHome, devPaths);

export const userHome: Effect.Effect<string> = Effect.map(
  homeVariable,
  (home) => home ?? homedir(),
);

export const launchAgentsDir: Effect.Effect<string> = Effect.map(userHome, (home) =>
  join(home, "Library", "LaunchAgents"),
);

export const agentPlistPath: Effect.Effect<string> = Effect.map(launchAgentsDir, (dir) =>
  join(dir, `${AGENT_LABEL}.plist`),
);
