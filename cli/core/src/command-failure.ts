import { Console, Effect } from "effect";
import { EXIT_ERROR } from "./exit-codes.ts";
import { setExitCode } from "./process-signals.ts";

export const reportFailure = (message: string) =>
  Console.error(`warmbuild: ${message}`).pipe(Effect.andThen(setExitCode(EXIT_ERROR)));
