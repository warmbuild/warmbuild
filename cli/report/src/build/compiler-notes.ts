import { MAX_COMPILER_CRASHES, type CompilerCrash } from "@warmbuild/api/ci-report/ci-report";
import { MAX_TYPECHECK_ENTRIES, type TypecheckEntry } from "@warmbuild/api/ci-report/typecheck";
import type { ActivityLog } from "@warmbuild/xcode/activity-log";
import { REPORT_FIELD_CHARS, TARGET } from "./tasks.ts";

// Paths stay absolute: typecheck/Collect.ts makes them relative to the checkout before anything
// leaves the machine.
export const compilerCrashesOf = (log: ActivityLog): Array<CompilerCrash> => {
  const seen = new Map<string, CompilerCrash>();
  for (const section of log.sections) {
    for (const note of section.compilerCrashes ?? []) {
      const key = `${note.path}:${note.line}`;
      const had = seen.get(key);
      seen.set(key, {
        file: note.path,
        line: note.line,
        target: TARGET.exec(section.signature)?.[1] ?? had?.target ?? "",
        hidesDiagnostic: note.hidesDiagnostic || (had?.hidesDiagnostic ?? false),
      });
    }
  }
  return [...seen.values()].slice(0, MAX_COMPILER_CRASHES);
};

const errorsFirst = (entry: TypecheckEntry) => (entry.kind === "error" ? 0 : 1);

const longerOrNamesTheTarget = (had: TypecheckEntry | undefined, ms: number, target: string) =>
  !had || ms > had.ms || (!had.target && target !== "");

export const typecheckOf = (log: ActivityLog): Array<TypecheckEntry> => {
  const seen = new Map<string, TypecheckEntry>();
  for (const section of log.sections) {
    for (const note of section.typecheck ?? []) {
      const key = `${note.path}:${note.line}:${note.column}:${note.kind}`;
      const had = seen.get(key);
      const target = TARGET.exec(section.signature)?.[1] ?? had?.target ?? "";
      if (!longerOrNamesTheTarget(had, note.ms, target)) continue;
      seen.set(key, {
        file: note.path,
        line: note.line,
        column: note.column,
        kind: note.kind,
        name: note.name.slice(0, REPORT_FIELD_CHARS),
        ms: note.ms,
        target,
      });
    }
  }
  return [...seen.values()]
    .sort((a, b) => errorsFirst(a) - errorsFirst(b) || b.ms - a.ms)
    .slice(0, MAX_TYPECHECK_ENTRIES);
};
