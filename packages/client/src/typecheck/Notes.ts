// Type-check times and failures in a compile task's output, the lines xcodebuild prints:
//   /path/File.swift:97:16: warning: instance method 'body' took 1520ms to type-check (limit: 100ms)
//   /path/File.swift:104:15: warning: expression took 812ms to type-check (limit: 100ms)
//   /path/File.swift:104:15: error: the compiler is unable to type-check this expression in reasonable time; …
// The first two come only with -warn-long-function-bodies / -warn-long-expression-type-checking; the
// error comes from every build. Only the location, the declaration's kind and name, and the time are
// kept.

export interface TypecheckNote {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly kind: "function" | "expression" | "error";
  readonly name: string;
  readonly ms: number;
}

const TIMED = /^(.+?\.swift):(\d+):(\d+): (?:warning|error): (.{1,300}?) took (\d+)ms to type-check \(limit: \d+ms\)/;
const GAVE_UP = /^(.+?\.swift):(\d+):(\d+): error: .{0,200}\bin reasonable time\b/;

export const typecheckNotes = (text: string): Array<TypecheckNote> => {
  if (!text.includes("type-check") && !text.includes("reasonable time")) return [];
  const out: Array<TypecheckNote> = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const timed = TIMED.exec(line);
    if (timed) {
      const name = timed[4]!;
      out.push({ path: timed[1]!, line: Number(timed[2]), column: Number(timed[3]), kind: name === "expression" ? "expression" : "function", name: name === "expression" ? "" : name, ms: Number(timed[5]) });
      continue;
    }
    const gaveUp = GAVE_UP.exec(line);
    if (gaveUp) out.push({ path: gaveUp[1]!, line: Number(gaveUp[2]), column: Number(gaveUp[3]), kind: "error", name: "", ms: 0 });
  }
  return out;
};
