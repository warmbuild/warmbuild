import type { Console } from "effect";
import { CLEAR_LINE } from "./terminal-escapes.ts";
import type { OutputShape } from "./terminal-output.ts";

type PrintingMethod = "log" | "info" | "warn" | "error";

export const clearingConsole = (inner: Console.Console, output: OutputShape): Console.Console => {
  const clearFirst =
    (method: PrintingMethod) =>
    (...args: ReadonlyArray<unknown>) => {
      output.write(CLEAR_LINE);
      inner[method](...args);
    };
  return {
    assert: (...args) => inner.assert(...args),
    clear: () => inner.clear(),
    count: (label) => inner.count(label),
    countReset: (label) => inner.countReset(label),
    debug: (...args) => inner.debug(...args),
    dir: (item, options) => inner.dir(item, options),
    dirxml: (...args) => inner.dirxml(...args),
    group: (...args) => inner.group(...args),
    groupCollapsed: (...args) => inner.groupCollapsed(...args),
    groupEnd: () => inner.groupEnd(),
    table: (data, properties) => inner.table(data, properties),
    time: (label) => inner.time(label),
    timeEnd: (label) => inner.timeEnd(label),
    timeLog: (label, ...args) => inner.timeLog(label, ...args),
    trace: (...args) => inner.trace(...args),
    log: clearFirst("log"),
    info: clearFirst("info"),
    warn: clearFirst("warn"),
    error: clearFirst("error"),
  };
};
