import { type Crash, type CrashOccurrence, frameText, meaningfulFrames, refLabel } from "@warmbuild/api/Crashes";

// The job summary's Crashes section: under each failed test, the app that crashed, why, the top
// frames below the abort, the earlier run with the same crash, and the full report on the dashboard.

export interface CrashMarkdownOptions {
  readonly repository: string;
  // The dashboard's page for the crash at this index of the report, when it was uploaded.
  readonly link?: ((index: number) => string | undefined) | undefined;
  // The newest earlier job with the same crash.
  readonly earlier?: ((crash: Crash) => CrashOccurrence | undefined) | undefined;
}

const SHOWN_FRAMES = 6;

export const crashMarkdown = (crashes: ReadonlyArray<Crash>, o: CrashMarkdownOptions): string => {
  if (crashes.length === 0) return "";
  const lines = ["#### Crashes", ""];
  crashes.forEach((c, i) => {
    const what = `**${c.process}**${c.bundleId && c.bundleId !== c.process ? ` (${c.bundleId})` : ""} crashed: ${c.exception}`;
    lines.push(`${c.test ? `\`${c.test}\` failed: ` : "During the tests, "}${what}${c.reason ? ` — ${c.reason}` : ""}`, "");
    const frames = meaningfulFrames(c.frames).slice(0, SHOWN_FRAMES);
    lines.push("```text", ...frames.map((f) => frameText(f)), "```");
    const notes: Array<string> = [];
    const before = o.earlier?.(c);
    if (before) {
      const run = `https://github.com/${o.repository}/actions/runs/${before.runId}${before.runAttempt > 1 ? `/attempts/${before.runAttempt}` : ""}`;
      notes.push(`Same crash as [run ${before.runId}](${run}) on ${refLabel(before)}.`);
    }
    // Only when the frames shown include the app's own without a line.
    if (frames.some((f) => f.own && f.line === null)) {
      notes.push(`No file and line for the app's frames${c.symbolication.note ? ` (${c.symbolication.note})` : ""}.`);
    }
    const link = o.link?.(i);
    if (link) notes.push(`[Full symbolicated report](${link})`);
    if (notes.length) lines.push(notes.join(" "));
    lines.push("");
  });
  return lines.join("\n");
};
