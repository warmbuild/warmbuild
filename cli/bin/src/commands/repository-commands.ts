import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { currentDevPaths } from "@warmbuild/dev/dev";
import { devLink } from "@warmbuild/dev/dev-commands";
import { devInit, teamMessage, webUrl } from "@warmbuild/dev/team-commands";
import { SOURCE_ROOT } from "@warmbuild/xcode/flags";
import { exitWith } from "./exit-with.ts";

const directoryArgument = Argument.String("dir").pipe(
  Argument.withDescription("A directory in the repository (default: the current one)"),
  Argument.withDefault("."),
);

export const initCommand = Command.make("init", { dir: directoryArgument }, (flags) =>
  Effect.gen(function* () {
    const paths = yield* currentDevPaths;
    return yield* exitWith(yield* devInit({ dir: flags.dir, paths }));
  }),
).pipe(
  Command.withDescription(
    "Once per repository, by its owner: commit an optional include (the cache on Macs with " +
      "Warmbuild) and a build step that, on Macs without it, prints one warning with the " +
      "install line",
  ),
);

export const inviteCommand = Command.make("invite", {}, () =>
  Effect.flatMap(webUrl, (web) => Console.log(teamMessage(web))),
).pipe(
  Command.withDescription("Print a message for the team chat: the install line and what it does"),
);

export const linkCommand = Command.make("link", { dir: directoryArgument }, (flags) =>
  devLink(flags.dir).pipe(Effect.flatMap(exitWith)),
).pipe(
  Command.withDescription(
    `Point ${SOURCE_ROOT} at this checkout (for #filePath and the debugger) and map its worktrees`,
  ),
);
