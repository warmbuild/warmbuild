import { Console, Effect } from "effect";
import { agentPlistPath, currentDevPaths, type DevPaths } from "./dev.ts";
import { launchctl } from "./launch-agent.ts";
import { writeXcconfig } from "./dev-xcconfig.ts";
import { removeIfPresent } from "@warmbuild/core/files";
import { headerLine, Output, waiting } from "@warmbuild/core/terminal/output";
import { stopRunningDaemon } from "./daemon/stop.ts";

const isMac = process.platform === "darwin";

const OFF_HEADER = {
  state: "off",
  title: "Warmbuild is",
  rest: ": builds run without the cache. warmbuild start turns it back on.",
} as const;
const QUIET_OFF_LINE = "Warmbuild: off";

const STOPPING_LABEL = "Stopping the cache (the server finishes its uploads)…";

const removeLaunchAgent = Effect.gen(function* () {
  const plist = yield* agentPlistPath;
  yield* removeIfPresent(plist);
  yield* launchctl(["unsetenv", "XCODE_XCCONFIG_FILE"]);
});

const turnOff = Effect.fnUntraced(function* (paths: DevPaths) {
  yield* stopRunningDaemon(paths);
  if (isMac) yield* removeLaunchAgent;
  yield* writeXcconfig(paths, false);
  yield* removeIfPresent(paths.pid);
});

export const devStop = Effect.fn("devStop")(function* (options: { readonly quiet?: boolean } = {}) {
  const paths = yield* currentDevPaths;
  if (options.quiet) {
    yield* turnOff(paths);
    yield* Console.log(QUIET_OFF_LINE);
    return;
  }
  yield* waiting(STOPPING_LABEL, turnOff(paths));
  const { style } = yield* Output;
  yield* Console.log(headerLine(style, OFF_HEADER));
});
