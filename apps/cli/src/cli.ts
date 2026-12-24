import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { SecretStore } from "@warmbuild/auth/credentials";
import { helpExitCode, isShowHelp } from "@warmbuild/core/process/exit-codes";
import { DEFAULT_URL, DEFAULT_WEB } from "@warmbuild/core/service-urls";
import { layer as terminalOutput } from "@warmbuild/core/terminal/output";
import { VERSION } from "@warmbuild/core/version";
import { analyticsCommands } from "@warmbuild/dev/analytics/commands";
import { gcCommand } from "@warmbuild/dev/gc-command";
import { prewarmCommand } from "@warmbuild/dev/prewarm/commands";
import { testsCommand } from "@warmbuild/selection/command";
import { testCacheCommand } from "@warmbuild/testcache/test-cache-command";
import { typecheckCommand } from "@warmbuild/typecheck/command";
import { ciReportCommand } from "./commands/ci-report/command.ts";
import { exitWith } from "./commands/exit-with.ts";
import { flagsCommand } from "./commands/flags-command.ts";
import { loginCommand } from "./commands/login-command.ts";
import {
  doctorCommand,
  statusCommand,
  updateCommand,
  waitCommand,
} from "./commands/mac-status-commands.ts";
import { packagesCommand } from "./commands/packages-command.ts";
import { initCommand, inviteCommand, linkCommand } from "./commands/repository-commands.ts";
import { runBuildCommand } from "./commands/run-build-command.ts";
import {
  daemonCommand,
  selftestCommand,
  serveCommand,
  superviseCommand,
} from "./commands/server/commands.ts";
import { startCommand } from "./commands/start-command.ts";
import { stopCommand } from "./commands/stop-command.ts";

export { DEFAULT_URL, DEFAULT_WEB };

const root = Command.make("warmbuild").pipe(
  Command.withDescription("Warmbuild: a remote compilation cache for Xcode"),
  Command.withSubcommands([
    loginCommand,
    startCommand,
    stopCommand,
    statusCommand,
    waitCommand,
    doctorCommand,
    gcCommand,
    prewarmCommand,
    updateCommand,
    initCommand,
    inviteCommand,
    linkCommand,
    runBuildCommand,
    ciReportCommand,
    ...analyticsCommands,
    testsCommand,
    testCacheCommand,
    packagesCommand,
    typecheckCommand,
    flagsCommand,
    daemonCommand,
    serveCommand,
    superviseCommand,
    selftestCommand,
  ]),
);

root.pipe(
  Command.run({ version: VERSION }),
  Effect.catchIf(isShowHelp, (help) => exitWith(helpExitCode(help))),
  Effect.provide([SecretStore.layer, FetchHttpClient.layer, terminalOutput]),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
