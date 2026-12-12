import { CliError } from "effect/cli";

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
// 2 as for the shell's builtins and getopt-style tools.
export const EXIT_USAGE = 2;
// 124 as coreutils' timeout(1), so a script treats both alike.
export const EXIT_TIMEOUT = 124;

export const isShowHelp = (error: unknown): error is CliError.ShowHelp =>
  CliError.isCliError(error) && error._tag === "ShowHelp";

export const helpExitCode = (help: CliError.ShowHelp) =>
  help.errors.length > 0 ? EXIT_USAGE : EXIT_OK;
