import {
  type Crash,
  type CrashOccurrence,
  frameText,
  meaningfulFrames,
  refLabel,
} from "@warmbuild/api/ci-report/crashes";

export interface CrashMarkdownOptions {
  readonly repository: string;
  readonly link?: ((index: number) => string | undefined) | undefined;
  readonly earlier?: ((crash: Crash) => CrashOccurrence | undefined) | undefined;
}

const SHOWN_FRAMES = 6;

const whatCrashed = (crash: Crash) => {
  const bundle = crash.bundleId && crash.bundleId !== crash.process ? ` (${crash.bundleId})` : "";
  return `**${crash.process}**${bundle} crashed: ${crash.exception}`;
};

const headline = (crash: Crash) => {
  const during = crash.test ? `\`${crash.test}\` failed: ` : "During the tests, ";
  const reason = crash.reason ? ` — ${crash.reason}` : "";
  return `${during}${whatCrashed(crash)}${reason}`;
};

const runUrl = (repository: string, occurrence: CrashOccurrence) => {
  const attempt = occurrence.runAttempt > 1 ? `/attempts/${occurrence.runAttempt}` : "";
  return `https://github.com/${repository}/actions/runs/${occurrence.runId}${attempt}`;
};

const earlierNote = (crash: Crash, options: CrashMarkdownOptions) => {
  const before = options.earlier?.(crash);
  if (!before) return [];
  const run = runUrl(options.repository, before);
  return [`Same crash as [run ${before.runId}](${run}) on ${refLabel(before)}.`];
};

const missingLinesNote = (crash: Crash, frames: ReadonlyArray<Crash["frames"][number]>) => {
  if (!frames.some((frame) => frame.own && frame.line === null)) return [];
  const why = crash.symbolication.note ? ` (${crash.symbolication.note})` : "";
  return [`No file and line for the app's frames${why}.`];
};

const linkNote = (index: number, options: CrashMarkdownOptions) => {
  const link = options.link?.(index);
  return link ? [`[Full symbolicated report](${link})`] : [];
};

const crashSection = (crash: Crash, index: number, options: CrashMarkdownOptions) => {
  const frames = meaningfulFrames(crash.frames).slice(0, SHOWN_FRAMES);
  const notes = [
    ...earlierNote(crash, options),
    ...missingLinesNote(crash, frames),
    ...linkNote(index, options),
  ];
  return [
    headline(crash),
    "",
    "```text",
    ...frames.map((frame) => frameText(frame)),
    "```",
    ...(notes.length ? [notes.join(" ")] : []),
    "",
  ];
};

export const crashMarkdown = (
  crashes: ReadonlyArray<Crash>,
  options: CrashMarkdownOptions,
): string => {
  if (crashes.length === 0) return "";
  const sections = crashes.flatMap((crash, index) => crashSection(crash, index, options));
  return ["#### Crashes", "", ...sections].join("\n");
};
