import { Effect, Option, Terminal } from "effect";
import { Command, Flag } from "effect/cli";
import { devStart } from "@warmbuild/dev/start/start";
import type { ProfileChoice } from "@warmbuild/dev/start/shell-profile";
import { startCiServer } from "./server/ci-server.ts";
import { exitWith } from "./exit-with.ts";
import { dir, log, pidFile, quiet, stats, url, write } from "./shared-flags.ts";
import { askYesNo } from "./terminal-questions.ts";

interface ProfileFlags {
  readonly addToProfile: boolean;
  readonly noModifyProfile: boolean;
}

interface ThisMacFlags extends ProfileFlags {
  readonly write: boolean;
  readonly addInclude: boolean;
  readonly noAgent: boolean;
  readonly quiet: boolean;
}

const profileChoice = (flags: ProfileFlags, interactive: boolean): ProfileChoice => {
  if (flags.noModifyProfile) return "print";
  if (flags.addToProfile) return "add";
  return interactive ? "ask" : "print";
};

const startOnThisMac = (flags: ThisMacFlags) =>
  Effect.gen(function* () {
    const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
    const includeChoice = flags.addInclude ? "add" : interactive ? "ask" : "suggest";
    const terminal = yield* Terminal.Terminal;
    const code = yield* devStart({
      write: flags.write,
      agent: !flags.noAgent && process.platform === "darwin",
      quiet: flags.quiet,
      include: includeChoice,
      profile: profileChoice(flags, interactive),
      ask: (question) =>
        askYesNo(question).pipe(Effect.provideService(Terminal.Terminal, terminal)),
    });
    yield* exitWith(code);
  });

const addIncludeFlag = Flag.Boolean("add-include").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    'Add #include? "warmbuild.local.xcconfig" to this project\'s xcconfig (or project.yml) ' +
      "without asking: the project's own targets then need no XCODE_XCCONFIG_FILE (Swift " +
      "package targets still do)",
  ),
);
const addToProfileFlag = Flag.Boolean("add-to-profile").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Add export XCODE_XCCONFIG_FILE=… to the login shell's profile (~/.zshrc or " +
      "~/.bash_profile) without asking, so xcodebuild in new shells uses the cache",
  ),
);
const noModifyProfileFlag = Flag.Boolean("no-modify-profile").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Never edit the shell's profile; print the XCODE_XCCONFIG_FILE line"),
);
const noAgentFlag = Flag.Boolean("no-agent").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Run in the background without a LaunchAgent (not restarted after a reboot)",
  ),
);
const ciSocketFlag = Flag.String("socket").pipe(
  Flag.withDescription("Unix socket the server listens on (the Action's mode)"),
  Flag.optional,
);

export const startCommand = Command.make(
  "start",
  {
    socket: ciSocketFlag,
    dir,
    url,
    stats,
    pid: pidFile,
    log,
    write,
    addInclude: addIncludeFlag,
    addToProfile: addToProfileFlag,
    noModifyProfile: noModifyProfileFlag,
    noAgent: noAgentFlag,
    quiet,
  },
  (flags) =>
    Effect.gen(function* () {
      if (Option.isNone(flags.socket)) return yield* startOnThisMac(flags);
      yield* startCiServer({ ...flags, socket: flags.socket.value });
    }),
).pipe(
  Command.withDescription(
    "Start the cache for local builds (in a checkout), or with --socket the supervised server " +
      "for a CI job",
  ),
);
