import { Console, Effect } from "effect";

// `--quiet`: a command prints only its one-line result. Its steps keep printing as they always
// do; they print into this console, which drops every line. Diagnostics (Effect.log*) go to the
// logger and are not affected.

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
  Effect.provideService(effect, Console.Console, silentConsole);
