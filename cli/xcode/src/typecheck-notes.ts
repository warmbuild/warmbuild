// Type-check times and failures in a compile task's output, the lines xcodebuild prints:
//   /path/File.swift:97:16: warning: instance method 'body' took 1520ms to type-check
//     (limit: 100ms)
//   /path/File.swift:104:15: warning: expression took 812ms to type-check (limit: 100ms)
//   /path/File.swift:104:15: error: the compiler is unable to type-check this expression in
//     reasonable time; …
// The first two come only with -warn-long-function-bodies / -warn-long-expression-type-checking;
// the error comes from every build. Only the location, the declaration's kind and name, and the
// time are kept.

export interface TypecheckNote {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly kind: "function" | "expression" | "error";
  readonly name: string;
  readonly ms: number;
}

// "<file>.swift:<line>:<column>: ", where each note starts.
const LOCATION = String.raw`^(.+?\.swift):(\d+):(\d+): `;
const TIMED = new RegExp(
  LOCATION +
    String.raw`(?:warning|error): (.{1,300}?) took (\d+)ms to type-check \(limit: \d+ms\)`,
);
const GAVE_UP = new RegExp(LOCATION + String.raw`error: .{0,200}\bin reasonable time\b`);

const timedNote = (match: RegExpExecArray): TypecheckNote => {
  const subject = match[4]!;
  const expression = subject === "expression";
  return {
    path: match[1]!,
    line: Number(match[2]),
    column: Number(match[3]),
    kind: expression ? "expression" : "function",
    name: expression ? "" : subject,
    ms: Number(match[5]),
  };
};

const gaveUpNote = (match: RegExpExecArray): TypecheckNote => ({
  path: match[1]!,
  line: Number(match[2]),
  column: Number(match[3]),
  kind: "error",
  name: "",
  ms: 0,
});

const noteOf = (line: string): TypecheckNote | undefined => {
  const timed = TIMED.exec(line);
  if (timed) return timedNote(timed);
  const gaveUp = GAVE_UP.exec(line);
  return gaveUp ? gaveUpNote(gaveUp) : undefined;
};

export const typecheckNotes = (text: string): Array<TypecheckNote> => {
  if (!text.includes("type-check") && !text.includes("reasonable time")) return [];
  return text.split(/\r\n|\r|\n/).flatMap((line) => noteOf(line) ?? []);
};
