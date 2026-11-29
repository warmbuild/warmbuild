import { Console, Effect } from "effect";
import { Output, plainOutput } from "./terminal-output.ts";

// `--quiet`: a command prints only its one-line result. Its steps keep printing as they always
// do; they print into this console, which drops every line. Diagnostics (Effect.log*) go to the
// logger and are not affected. Nor does it animate: a spinner has no place in one line.

const ignore = () => {};

const silentConsole: Console.Console = {
  assert: ignore,
  clear: ignore,
  count: ignore,
  countReset: ignore,
  debug: ignore,
  dir: ignore,
  dirxml: ignore,
  error: ignore,
  group: ignore,
  groupCollapsed: ignore,
  groupEnd: ignore,
  info: ignore,
  log: ignore,
  table: ignore,
  time: ignore,
  timeEnd: ignore,
  timeLog: ignore,
  trace: ignore,
  warn: ignore,
};

export const quietly = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(Console.Console, silentConsole),
    Effect.provideService(Output, plainOutput),
  );
