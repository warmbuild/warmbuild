// Xcode 26.6's Swift compiler crashed while recording a diagnostic for the cache: the build
// then failed without the message.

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
