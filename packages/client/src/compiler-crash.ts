// A crash of the Swift compiler in a compile task's output, the stack dump swift-frontend prints:
//   Please submit a bug report (https://swift.org/contributing/#reporting-bugs) and include …
//   Stack dump:
//   …
//   9.  While type-checking statement at [/path/File.swift:391:13 - line:391:56] RangeText="…"
//   10. While type-checking-target starting at /path/File.swift:391:20
//   …
//   12 swift-frontend … swift::CachingDiagnosticsProcessor::Implementation::handleDiagnostic(…)
// With Warmbuild's settings, Xcode 26.6 crashed like this while it recorded an ordinary error (a
// member the SDK does not have) and a warning (a variable never mutated) in one package target:
// the build then fails without the message. Xcode 27 printed the same warning. Only the innermost
// location and whether the diagnostics cache was on the stack are kept.

export interface CompilerCrashNote {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  // The compiler crashed while writing a diagnostic for the cache: there is an error or a warning
  // at this place that it never printed.
  readonly hidesDiagnostic: boolean;
}

const STACK_DUMP = "Stack dump:";
const DIAGNOSTICS_CACHE_FRAME = "CachingDiagnosticsProcessor";
// The frames the compiler lists outermost first, so the last match is the innermost.
const TYPE_CHECKING_AT =
  /While type-checking(?:-target starting at | statement at \[)(.+?\.swift):(\d+):(\d+)/g;

const innermostLocation = (dump: string) => {
  const matches = [...dump.matchAll(TYPE_CHECKING_AT)];
  return matches.at(-1);
};

// One note per stack dump that names a place in a Swift file.
export const compilerCrashNotes = (text: string): Array<CompilerCrashNote> => {
  if (!text.includes(STACK_DUMP)) return [];
  return text
    .split(STACK_DUMP)
    .slice(1)
    .flatMap((dump) => {
      const location = innermostLocation(dump);
      if (!location) return [];
      return [
        {
          path: location[1]!,
          line: Number(location[2]),
          column: Number(location[3]),
          hidesDiagnostic: dump.includes(DIAGNOSTICS_CACHE_FRAME),
        },
      ];
    });
};
