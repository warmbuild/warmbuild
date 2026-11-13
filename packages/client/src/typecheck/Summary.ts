import type { CiReport } from "@warmbuild/api/CiReport";
import { seconds } from "@warmbuild/api/Findings";
import { entriesOf, typecheckDiff, type TypecheckBaseline, type TypecheckEntry } from "@warmbuild/api/Typecheck";

// The job summary's type-check section and the warnings GitHub shows on the pull request's diff.

const where = (e: TypecheckEntry) => `${e.file}:${e.line}`;
const what = (e: TypecheckEntry) => (e.kind === "expression" ? "an expression" : e.name || "a function");
const ms = (n: number) => (n < 1000 ? `${Math.round(n)} ms` : seconds(n));

export const typecheckMarkdown = (report: CiReport, baselines: ReadonlyArray<TypecheckBaseline> | null): string => {
  const run = report.typecheck ?? null;
  const entries = entriesOf(report);
  if (entries.length === 0 && (!run || run.off !== null || run.targets.length === 0)) return "";
  const diff = typecheckDiff(report, baselines ?? []);
  const lines = ["#### Type-checking", ""];
  for (const e of diff.errors.slice(0, 10)) {
    lines.push(`- :x: \`${where(e)}\`${e.target ? ` (${e.target})` : ""}: the compiler gave up type-checking this expression ("unable to type-check this expression in reasonable time"). Split it into smaller expressions with explicit types.`);
  }
  if (diff.errors.length) lines.push("");
  if (run && run.targets.length > 0) {
    const changed = diff.rows.filter((r) => r.entry.changed).sort((a, b) => (b.addedMs ?? b.entry.ms) - (a.addedMs ?? a.entry.ms));
    if (changed.length > 0) {
      const top = changed[0]!;
      const added = diff.addedMs;
      const topText = `\`${where(top.entry)}\` ${what(top.entry)}, ${ms(top.entry.ms)}${top.addedMs !== null && !top.entry.added ? ` (${top.addedMs >= 0 ? "+" : ""}${ms(top.addedMs)} against the base branch)` : top.entry.added ? " (new code)" : ""}`;
      lines.push(
        added > 0
          ? `This pull request added about **${ms(added)}** of type-checking to every build that compiles its files; the most in ${topText}.`
          : `Code this pull request changed takes ${ms(diff.changedMs)} to type-check; the most in ${topText}.`,
      );
      if (diff.unknown > 0) lines.push(`${diff.unknown} changed ${diff.unknown === 1 ? "function has" : "functions have"} no earlier time to compare with (no job timed ${diff.unknown === 1 ? "it" : "them"} unchanged).`);
      lines.push("");
    } else if (diff.errors.length === 0) {
      lines.push(`No function in the code this pull request changed takes ${run.thresholdMs} ms or more to type-check.`, "");
    }
    const rows = diff.rows.slice(0, 10);
    if (rows.length) {
      lines.push("| Where | What | Time | Base branch | |", "| --- | --- | ---: | ---: | --- |");
      for (const r of rows) {
        const flag = r.entry.ms >= run.warnMs ? ":warning: slow" : "";
        const status = r.entry.added ? "new" : r.entry.changed ? "changed" : "";
        lines.push(`| \`${where(r.entry)}\` | ${what(r.entry)} | ${ms(r.entry.ms)} | ${r.baselineMs !== null ? ms(r.baselineMs) : "–"} | ${[status, flag].filter(Boolean).join(", ")} |`);
      }
      lines.push("");
    }
    lines.push(
      `<sub>Timed in ${run.targets.length === 1 ? "target" : "targets"} ${run.targets.map((t) => `\`${t}\``).join(", ")} (the ones this pull request changes) with the compiler's own timers, from ${run.thresholdMs} ms; above ${ms(run.warnMs)} counts as slow. The timers are part of the compilation cache key, so these targets compile without the cache in this job; the default branch never gets them.${run.skipped?.length ? ` Not timed: ${run.skipped.map((x) => `\`${x.target}\` (${x.files} unchanged files would compile without the cache; raise typecheck-max-files to time it)`).join(", ")}.` : ""}</sub>`,
      "",
    );
  }
  return lines.join("\n");
};

// GitHub workflow commands: an error on each place the compiler gave up, a warning on slow changed
// code. Paths must be relative to the checkout; bare file names (outside it) get none.
export const typecheckAnnotations = (report: CiReport): Array<string> => {
  const run = report.typecheck ?? null;
  const out: Array<string> = [];
  const clean = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const prop = (s: string) => clean(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
  const entries = entriesOf(report);
  for (const e of entries.filter((x) => x.kind === "error" && x.file.includes("/")).slice(0, 10))
    out.push(`::error file=${prop(e.file)},line=${e.line},col=${e.column},title=${prop("Type-check gave up")}::${clean("The compiler could not type-check this expression in reasonable time. Split it into smaller expressions with explicit types.")}`);
  if (run)
    for (const e of entries
      .filter((x) => x.kind === "function" && x.changed && x.ms >= run.warnMs && x.file.includes("/"))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 10))
      out.push(`::warning file=${prop(e.file)},line=${e.line},title=${prop("Slow type-check")}::${clean(`${what(e)} takes ${ms(e.ms)} to type-check. Long expressions, literals without types and big result-builder bodies are the usual cause; add types or split it.`)}`);
  return out;
};
