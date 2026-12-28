import { Console, Effect, FileSystem, Option } from "effect";
import type { Base } from "./git/base-commit.ts";
import type { BaselineNote } from "./incremental/incremental.ts";
import type { Selection } from "./select.ts";
import { swiftFilter } from "./swift-filter.ts";
import type { Format, Outputs } from "./tests-flags.ts";
import type { XcodebuildSelection } from "./xcodebuild-selection.ts";

const SUMMARY_TABLE_ROWS = 50;

export interface SelectionRecord {
  readonly all: boolean;
  readonly reason: string;
  readonly base: string | null;
  readonly baseline: string | null;
  readonly changed: number;
  readonly selectedTests: number;
  readonly totalTests: number;
  readonly ids: ReadonlyArray<string>;
  readonly targets: ReadonlyArray<string>;
}

export const toRecord = (
  s: Selection,
  base: string | null,
  baseline: string | null,
): SelectionRecord => ({
  all: s.all,
  reason: s.reason,
  base,
  baseline,
  changed: s.changed,
  selectedTests: s.selectedTests,
  totalTests: s.totalTests,
  ids: s.ids,
  targets: s.targets,
});

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const summaryHead = (s: Selection, base: string) => {
  if (s.all) return `**Test selection:** every test runs: ${s.reason}.`;
  const files = plural(s.files.length, "file");
  return (
    `**Test selection:** ${s.selectedTests} of ${s.totalTests} tests in ${files} ` +
    `(${s.reason}, compared with ${base}). The default branch runs everything.`
  );
};

const whyText = (s: Selection, path: string) => {
  const why = s.why.get(path) ?? "";
  return why.includes("/") ? `reaches \`${why}\`` : why;
};

const baselineLine = (note: BaselineNote | null) =>
  note ? [`**Baseline:** ${note.text}.`, ""] : [];

export const markdown = (s: Selection, base: string, note: BaselineNote | null = null): string => {
  const head = [summaryHead(s, base), ...baselineLine(note)].join("\n");
  if (s.all || s.files.length === 0) return `${head}\n`;
  const shown = s.files.slice(0, SUMMARY_TABLE_ROWS);
  const rows = shown.map((f) => `| \`${f.path}\` | ${f.tests} | ${whyText(s, f.path)} |`);
  const more = s.files.length - SUMMARY_TABLE_ROWS;
  const moreRow = more > 0 ? [`| … ${more} more | | |`] : [];
  const table = ["| Test file | Tests | Why |", "| --- | --: | --- |", ...rows, ...moreRow];
  return [head, "", ...table, ""].join("\n");
};

export interface Written {
  readonly selection: Selection;
  readonly base: Base | null;
  readonly baseName: string;
  readonly baseline: string | null;
  readonly note: BaselineNote | null;
}

export const writeOutputs = (outputs: Outputs, written: Written, xcodeReason: string | null) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { selection, base, baseName, baseline, note } = written;
    if (Option.isSome(outputs.out)) {
      const record = JSON.stringify(toRecord(selection, base?.rev ?? null, baseline));
      yield* fileSystem.writeFileString(outputs.out.value, record);
    }
    if (Option.isSome(outputs.summary)) {
      const xcodeNote = xcodeReason ? `\nxcodebuild runs every test: ${xcodeReason}.\n` : "";
      const text = markdown(selection, baseName, note) + xcodeNote;
      yield* fileSystem.writeFileString(outputs.summary.value, text, { flag: "a" });
    }
  });

export const announce = (
  selection: Selection,
  baseName: string,
  note: BaselineNote | null,
  xcodeReason: string | null,
) =>
  Effect.gen(function* () {
    const counts = `${selection.selectedTests} of ${selection.totalTests} tests`;
    const line = selection.all
      ? `warmbuild: every test runs: ${selection.reason}`
      : `warmbuild: ${counts} (${selection.reason}; base ${baseName})`;
    yield* Console.error(line);
    if (note) yield* Console.error(`warmbuild: baseline: ${note.text}`);
    if (xcodeReason) yield* Console.error(`warmbuild: xcodebuild runs every test: ${xcodeReason}`);
  });

export interface Printed {
  readonly selection: Selection;
  readonly base: Base | null;
  readonly baseName: string;
  readonly baseline: string | null;
  readonly note: BaselineNote | null;
  readonly xcode: XcodebuildSelection;
  readonly schemeTargets: ReadonlySet<string> | null;
}

const jsonView = (printed: Printed) => {
  const { selection, xcode } = printed;
  return {
    ...toRecord(selection, printed.base?.rev ?? null, printed.baseline),
    xcodebuild: xcode.args,
    xcodebuildTests: xcode.tests,
    xcodebuildReason: xcode.reason,
    schemeTargets: printed.schemeTargets ? [...printed.schemeTargets].sort() : null,
    swiftFilter: swiftFilter(selection),
    files: selection.files.map((f) => ({ ...f, why: selection.why.get(f.path) ?? null })),
  };
};

export const printSelection = (format: Format, printed: Printed) => {
  switch (format) {
    case "xcodebuild":
      return Console.log(printed.xcode.args.join(" "));
    case "swift":
      return Console.log(swiftFilter(printed.selection) ?? "");
    case "json":
      return Console.log(JSON.stringify(jsonView(printed), null, 2));
    case "markdown":
      return Console.log(markdown(printed.selection, printed.baseName, printed.note));
  }
};
