import { CliError } from "effect/cli";

// The CLI's exit codes, the same for every command (docs/dev-cache.md lists them), so scripts and
// coding agents can tell a failure from a wrong command line or a wait that ran out. `run` is the
// exception: it exits with the build's own code.

// Done, or (status) the cache serves builds.
export const EXIT_OK = 0;
// Failed, or (status) the cache is off.
export const EXIT_ERROR = 1;
// The command line is wrong: unknown command or flag, missing argument, flags that clash. 2 as
// for the shell's builtins and getopt-style tools.
export const EXIT_USAGE = 2;
// Gave up waiting (wait, start, a CI server's start or stop). 124 as coreutils' timeout(1), so a
// script treats both alike.
export const EXIT_TIMEOUT = 124;

// A wrong command line fails the run with ShowHelp and its parse errors, after help and errors are
// printed; --help alone is a ShowHelp without errors.
export const isShowHelp = (error: unknown): error is CliError.ShowHelp =>
  CliError.isCliError(error) && error._tag === "ShowHelp";

// EXIT_USAGE for a wrong command line instead of the runtime's 1; EXIT_OK for --help.
export const helpExitCode = (help: CliError.ShowHelp) =>
  help.errors.length > 0 ? EXIT_USAGE : EXIT_OK;
