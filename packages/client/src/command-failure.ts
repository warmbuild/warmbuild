import { Console, Effect } from "effect";
import { setExitCode } from "./process-signals.ts";

// An error the user can act on: one line on stderr, exit code 1.
export const reportFailure = (message: string) =>
  Console.error(`warmbuild: ${message}`).pipe(Effect.andThen(setExitCode(1)));
