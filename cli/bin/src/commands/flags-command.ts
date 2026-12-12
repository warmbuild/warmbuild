import { resolve } from "node:path";
import { Console, Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { SOURCE_ROOT, xcodebuildSettings } from "@warmbuild/xcode/flags";
import { linkedSettings } from "./linked-settings.ts";
import { casPath, socket, workspace } from "./shared-flags.ts";

const linkFlag = Flag.Boolean("link").pipe(
  Flag.withDefault(false),
  Flag.withDescription(`Link ${SOURCE_ROOT} to the workspace and map it there`),
);

export const flagsCommand = Command.make(
  "flags",
  { socket, casPath, workspace, link: linkFlag },
  (flags) =>
    Effect.gen(function* () {
      const options = {
        socket: flags.socket,
        casPath: flags.casPath,
        workspace: resolve(flags.workspace),
      };
      const settings = flags.link ? yield* linkedSettings(options) : xcodebuildSettings(options);
      yield* Console.log(settings.join("\n"));
    }),
).pipe(Command.withDescription("Print the xcodebuild settings, one per line"));
