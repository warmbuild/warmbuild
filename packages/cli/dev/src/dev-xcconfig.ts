import { join } from "node:path";
import { Effect } from "effect";
import { readTextIfPresent, writeIfChanged } from "@warmbuild/core/files";
import { SOURCE_ROOT, xcodebuildSettings } from "@warmbuild/xcode/flags";
import type { DevPaths } from "./dev.ts";
import { writeState } from "./state-file.ts";
import { type SlotTable, xcodeIdentifier } from "./linked/worktree-slots.ts";

// The projects' Warmbuild build step (reminder.ts) reads this, so it stays silent on every Mac
// that has Warmbuild, running or stopped.
export const INSTALLED_SETTING = "WARMBUILD_INSTALLED = YES";
const DISABLED =
  "// Warmbuild is stopped: builds run without the cache. `warmbuild start` turns it back on.\n" +
  `${INSTALLED_SETTING}\n`;

export const CAS_PATH = "$(WARMBUILD_DERIVED_DATA)/CompilationCache.noindex";

const SERVICE_PATH_SETTING = "COMPILATION_CACHE_REMOTE_SERVICE_PATH=";

const slotSettings = (paths: DevPaths, slots: Readonly<SlotTable>) =>
  Object.entries(slots).map(
    ([worktree, slot]) =>
      `WARMBUILD_SOCKET_${xcodeIdentifier(worktree)}=${join(paths.slots, `${slot}.sock`)}`,
  );

const xcconfigLine = (setting: string) => {
  const at = setting.indexOf("=");
  return `${setting.slice(0, at)} = ${setting.slice(at + 1)}`;
};

export const xcconfigText = (
  paths: DevPaths,
  projects: ReadonlyMap<string, string>,
  slots: Readonly<SlotTable> = {},
) => {
  const sockets = slotSettings(paths, slots);
  const socket = sockets.length
    ? `$(WARMBUILD_SOCKET_$(WARMBUILD_CHECKOUT:identifier):default=${paths.socket})`
    : paths.socket;
  const settings = xcodebuildSettings({
    socket,
    // Each DerivedData folder keeps its own on-disk cache: one shared folder would answer a
    // worktree's lookups with what another worktree fetched, out of the server's sight, and
    // `status` could not count them.
    casPath: CAS_PATH,
    workspace: SOURCE_ROOT,
    projects,
  });
  const withSockets = settings.flatMap((setting) =>
    setting.startsWith(SERVICE_PATH_SETTING) ? [...sockets, setting] : [setting],
  );
  return [
    "// Written by warmbuild; `warmbuild stop` empties it. Same settings as the GitHub Action,",
    "// except that each build maps its own checkout (found from SRCROOT) to /tmp/warmbuild/src.",
    ...withSockets.map(xcconfigLine),
    INSTALLED_SETTING,
    "",
  ].join("\n");
};

export const writeXcconfig = Effect.fn("writeXcconfig")(function* (
  paths: DevPaths,
  enabled: boolean,
  projects: ReadonlyMap<string, string> = new Map(),
  slots: Readonly<SlotTable> = {},
) {
  if (enabled) {
    yield* writeState(paths.projects, JSON.stringify(Object.fromEntries(projects), null, 2));
  }
  const text = enabled ? xcconfigText(paths, projects, slots) : DISABLED;
  return yield* writeIfChanged(paths.xcconfig, text).pipe(Effect.orDie);
});

export const xcconfigEnabled = Effect.fn("xcconfigEnabled")(function* (paths: DevPaths) {
  const text = yield* readTextIfPresent(paths.xcconfig);
  return text?.includes("COMPILATION_CACHE_REMOTE_SERVICE_PATH") ?? false;
});
