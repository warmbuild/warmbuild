import { Console, Effect } from "effect";
import { linkedBuildSettings, unlinkedWarning } from "@warmbuild/xcode/flags";

// A failed link is reported, but the map stays: without it no compile of the checkout's sources
// hits CI.
export const linkedSettings = (options: {
  readonly socket: string;
  readonly casPath: string;
  readonly workspace: string;
}) =>
  Effect.gen(function* () {
    const { settings, link } = yield* linkedBuildSettings(options);
    if (!link.linked) yield* Console.error(unlinkedWarning(link.reason));
    return settings;
  });
