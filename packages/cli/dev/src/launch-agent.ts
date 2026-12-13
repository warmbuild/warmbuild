import { Effect } from "effect";
import { outputIfSucceeds, runCommand } from "@warmbuild/core/process/run-command";
import type { DevPaths } from "./dev.ts";

export const AGENT_LABEL = "com.warmbuild.cache";

const xml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const launchAgentPlist = (paths: DevPaths, start: ReadonlyArray<string>, write: boolean) => {
  const args = [...start, "daemon", ...(write ? ["--write"] : [])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(paths.log)}</string>
  <key>StandardErrorPath</key><string>${xml(paths.log)}</string>
</dict>
</plist>
`;
};

const LAUNCHCTL_TIMEOUT = "30 seconds";

const LAUNCHCTL_FAILED = -1;

export const launchctl = (args: ReadonlyArray<string>) =>
  runCommand("/bin/launchctl", args, { timeout: LAUNCHCTL_TIMEOUT }).pipe(
    Effect.map((result) => result.exitCode),
    Effect.orElseSucceed(() => LAUNCHCTL_FAILED),
  );

export const guiDomain = () => `gui/${process.getuid?.() ?? 501}`;

const LAUNCHD_PID_LINE = /^\s*pid = (\d+)$/m;

export const parseLaunchdPid = (printed: string): number | undefined => {
  const match = LAUNCHD_PID_LINE.exec(printed);
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

export const launchdAgentPid = Effect.fn("launchdAgentPid")(function* () {
  const target = `${guiDomain()}/${AGENT_LABEL}`;
  const printed = yield* outputIfSucceeds("/bin/launchctl", ["print", target], {
    timeout: LAUNCHCTL_TIMEOUT,
  });
  return printed === undefined ? undefined : parseLaunchdPid(printed);
});
