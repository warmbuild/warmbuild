import type { CiReport } from "@warmbuild/api/CiReport";
import { seconds } from "@warmbuild/api/report-figures";
import {
  entriesOf,
  type TypecheckBaseline,
  typecheckDiff,
  type TypecheckEntry,
} from "@warmbuild/api/Typecheck";

// The job summary's type-check section and the warnings GitHub shows on the pull request's diff.

// Places the summary and the annotations name at most; more would bury the first ones.
const SHOWN_ERRORS = 10;
const SHOWN_ROWS = 10;
const SHOWN_ANNOTATIONS = 10;

type Diff = ReturnType<typeof typecheckDiff>;
type Row = Diff["rows"][number];
type Run = NonNullable<CiReport["typecheck"]>;

const where = (entry: TypecheckEntry) => `${entry.file}:${entry.line}`;
const what = (entry: TypecheckEntry) =>
  entry.kind === "expression" ? "an expression" : entry.name || "a function";
const ms = (n: number) => (n < 1000 ? `${Math.round(n)} ms` : seconds(n));

const errorLine = (entry: TypecheckEntry) => {
  const target = entry.target ? ` (${entry.target})` : "";
  return (
    `- :x: \`${where(entry)}\`${target}: the compiler gave up type-checking this expression ` +
    '("unable to type-check this expression in reasonable time"). ' +
    "Split it into smaller expressions with explicit types."
  );
};

// How a changed function's time compares with the base branch.
const againstBase = (row: Row) => {
  if (row.addedMs !== null && !row.entry.added) {
    const sign = row.addedMs >= 0 ? "+" : "";
    return ` (${sign}${ms(row.addedMs)} against the base branch)`;
  }
  return row.entry.added ? " (new code)" : "";
};

const costOf = (row: Row) => row.addedMs ?? row.entry.ms;

const changedLines = (diff: Diff) => {
  const changed = diff.rows
    .filter((row) => row.entry.changed)
    .sort((a, b) => costOf(b) - costOf(a));
  const top = changed[0];
  if (!top) return undefined;
  const topTime = `${ms(top.entry.ms)}${againstBase(top)}`;
  const topText = `\`${where(top.entry)}\` ${what(top.entry)}, ${topTime}`;
  const headline =
    diff.addedMs > 0
      ? `This pull request added about **${ms(diff.addedMs)}** of type-checking to every build ` +
        `that compiles its files; the most in ${topText}.`
      : `Code this pull request changed takes ${ms(diff.changedMs)} to type-check; ` +
        `the most in ${topText}.`;
  if (diff.unknown === 0) return [headline, ""];
  const one = diff.unknown === 1;
  const unknown =
    `${diff.unknown} changed ${one ? "function has" : "functions have"} no earlier time to ` +
    `compare with (no job timed ${one ? "it" : "them"} unchanged).`;
  return [headline, unknown, ""];
};

const tableRow = (row: Row, run: Run) => {
  const flag = row.entry.ms >= run.warnMs ? ":warning: slow" : "";
  const status = row.entry.added ? "new" : row.entry.changed ? "changed" : "";
  const baseline = row.baselineMs !== null ? ms(row.baselineMs) : "–";
  const notes = [status, flag].filter(Boolean).join(", ");
  const columns = [`\`${where(row.entry)}\``, what(row.entry), ms(row.entry.ms), baseline, notes];
  return `| ${columns.join(" | ")} |`;
};

const table = (diff: Diff, run: Run) => {
  const rows = diff.rows.slice(0, SHOWN_ROWS);
  if (rows.length === 0) return [];
  const head = ["| Where | What | Time | Base branch | |", "| --- | --- | ---: | ---: | --- |"];
  return [...head, ...rows.map((row) => tableRow(row, run)), ""];
};

const skippedText = (run: Run) => {
  if (!run.skipped?.length) return "";
  const skipped = run.skipped.map(
    (entry) =>
      `\`${entry.target}\` (${entry.files} unchanged files would compile without the cache; ` +
      "raise typecheck-max-files to time it)",
  );
  return ` Not timed: ${skipped.join(", ")}.`;
};

const footnote = (run: Run) => {
  const targets = run.targets.map((target) => `\`${target}\``).join(", ");
  const noun = run.targets.length === 1 ? "target" : "targets";
  return (
    `<sub>Timed in ${noun} ${targets} (the ones this pull request changes) with the compiler's ` +
    `own timers, from ${run.thresholdMs} ms; above ${ms(run.warnMs)} counts as slow. The timers ` +
    "are part of the compilation cache key, so these targets compile without the cache in this " +
    `job; the default branch never gets them.${skippedText(run)}</sub>`
  );
};

// What the timed targets showed: the changed code's cost, the table and how it was timed.
const timedLines = (diff: Diff, run: Run) => {
  const noSlowCode = [
    `No function in the code this pull request changed takes ${run.thresholdMs} ms or more to ` +
      "type-check.",
    "",
  ];
  const changed = changedLines(diff) ?? (diff.errors.length === 0 ? noSlowCode : []);
  return [...changed, ...table(diff, run), footnote(run), ""];
};

const isTimed = (run: Run | null): run is Run => !!run && run.targets.length > 0;

export const typecheckMarkdown = (
  report: CiReport,
  baselines: ReadonlyArray<TypecheckBaseline> | null,
): string => {
  const run = report.typecheck ?? null;
  const nothingTimed = !run || run.off !== null || run.targets.length === 0;
  if (entriesOf(report).length === 0 && nothingTimed) return "";
  const diff = typecheckDiff(report, baselines ?? []);
  const errors = diff.errors.slice(0, SHOWN_ERRORS).map(errorLine);
  const lines = ["#### Type-checking", "", ...errors, ...(diff.errors.length ? [""] : [])];
  if (isTimed(run)) lines.push(...timedLines(diff, run));
  return lines.join("\n");
};

// Workflow command text: %, CR and LF escaped; properties also escape : and ,.
const commandText = (text: string) =>
  text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const commandProperty = (text: string) =>
  commandText(text).replace(/:/g, "%3A").replace(/,/g, "%2C");

const GAVE_UP_MESSAGE =
  "The compiler could not type-check this expression in reasonable time. Split it into smaller " +
  "expressions with explicit types.";

const gaveUpAnnotation = (entry: TypecheckEntry) =>
  `::error file=${commandProperty(entry.file)},line=${entry.line},col=${entry.column},` +
  `title=${commandProperty("Type-check gave up")}::${commandText(GAVE_UP_MESSAGE)}`;

const slowAnnotation = (entry: TypecheckEntry) => {
  const message =
    `${what(entry)} takes ${ms(entry.ms)} to type-check. Long expressions, literals without ` +
    "types and big result-builder bodies are the usual cause; add types or split it.";
  return (
    `::warning file=${commandProperty(entry.file)},line=${entry.line},` +
    `title=${commandProperty("Slow type-check")}::${commandText(message)}`
  );
};

// Bare file names are outside the checkout: GitHub cannot place them.
const inCheckout = (entry: TypecheckEntry) => entry.file.includes("/");

// GitHub workflow commands: an error on each place the compiler gave up, a warning on slow changed
// code. Paths must be relative to the checkout; bare file names (outside it) get none.
export const typecheckAnnotations = (report: CiReport): Array<string> => {
  const run = report.typecheck ?? null;
  const entries = entriesOf(report).filter(inCheckout);
  const gaveUp = entries
    .filter((entry) => entry.kind === "error")
    .slice(0, SHOWN_ANNOTATIONS)
    .map(gaveUpAnnotation);
  if (!run) return gaveUp;
  const slow = entries
    .filter((entry) => entry.kind === "function" && entry.changed && entry.ms >= run.warnMs)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, SHOWN_ANNOTATIONS)
    .map(slowAnnotation);
  return [...gaveUp, ...slow];
};
