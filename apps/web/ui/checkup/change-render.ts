// The checkup's last section: the exact change to the repository's workflows, as a diff of their
// real files, with copy buttons and a link to GitHub's editor. The plan is @warmbuild/api's
// checkup-change.ts; this only turns it into markup.
import type { CheckupChange, FileChange } from "@warmbuild/api/checkup-change";
import type { JobPlan } from "@warmbuild/api/workflow-setup";
import { Array, Record } from "effect";
import { escapeHtml } from "./render.ts";

const COPY_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 5.5V3.25c0-.97' +
  ".78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5M3.25 5.5h5.5c" +
  ".97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-1.75v-5.5c0-.97" +
  '.78-1.75 1.75-1.75Z"/></svg>';

/** Planner notes carry inline code in backticks. */
const withCode = (text: string) =>
  escapeHtml(text).replace(/`([^`]+)`/g, (_, code: string) => `<code>${code}</code>`);

const copyButton = (text: string, label: string) =>
  `<button type="button" class="btn" data-variant="secondary" data-size="sm" ` +
  `data-copy="${escapeHtml(text)}" aria-label="${label}">${COPY_ICON}${label}</button>`;

const diffClass = (line: string) => {
  if (line.startsWith("@@")) return "hunk";
  if (/^(diff |\+\+\+ |--- )/.test(line)) return "head";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
};

/** The patch as lines, the added ones marked; the file headers stay out of the way. */
const diffHtml = (patch: string) =>
  `<pre class="checkup-diff" tabindex="0" aria-label="The change as a diff"><code>` +
  patch
    .replace(/\n$/, "")
    .split("\n")
    .filter((line) => diffClass(line) !== "head")
    // Block spans, one a line: newlines between them would double the spacing inside <pre>.
    .map((line) => `<span data-line="${diffClass(line)}">${escapeHtml(line) || " "}</span>`)
    .join("") +
  `</code></pre>`;

const jobList = (jobs: ReadonlyArray<string>) =>
  jobs.map((job) => `<code>${escapeHtml(job)}</code>`).join(", ");

/** Each note once, with the jobs it applies to: a matrix of six jobs shares the same two notes. */
const notesHtml = (jobs: ReadonlyArray<JobPlan>) => {
  const pairs = jobs.flatMap((job) => job.notes.map((note) => ({ job: job.job, note })));
  const byNote = Array.groupBy(pairs, (pair) => pair.note);
  const items = Record.collect(byNote, (note, group) => {
    const names = group.map((pair) => pair.job);
    return `<li>${jobList(names)}: ${withCode(note)}</li>`;
  });
  return items.length > 0 ? `<ul class="note">${items.join("")}</ul>` : "";
};

const STATUS_LINE: Readonly<Record<JobPlan["status"], string>> = {
  add: "gets the step",
  "set-up": "already runs the Action",
  calls: "calls a workflow that builds with Xcode",
  "remote-call": "calls a workflow in another repository",
  manual: "needs the step added by hand",
};

const jobSummary = (jobs: ReadonlyArray<JobPlan>) =>
  jobs.map((job) => `<code>${escapeHtml(job.job)}</code> ${STATUS_LINE[job.status]}`).join("; ");

const fileHtml = (file: FileChange) => {
  const actions =
    file.patch === ""
      ? ""
      : `<div class="checkup-change-actions">` +
        copyButton(file.text, "Copy the new file") +
        copyButton(file.patch, "Copy the patch") +
        `<a class="btn" data-variant="primary" data-size="sm" href="${escapeHtml(file.editUrl)}" ` +
        `rel="noopener">Edit on GitHub</a></div>`;
  return (
    `<div class="checkup-change-file">` +
    `<p class="checkup-change-path"><code>${escapeHtml(file.path)}</code>: ` +
    `${jobSummary(file.jobs)}.</p>` +
    (file.patch === "" ? "" : diffHtml(file.patch)) +
    actions +
    notesHtml(file.jobs) +
    `</div>`
  );
};

const unknownsHtml = (unknowns: ReadonlyArray<string>) =>
  unknowns.length === 0
    ? ""
    : `<h4>What the change does not cover</h4><ul>` +
      unknowns.map((text) => `<li>${withCode(text)}</li>`).join("") +
      `</ul>`;

const intro = (change: CheckupChange) => {
  const edited = change.files.filter((file) => file.patch !== "").length;
  if (edited === 0) {
    return (
      `<p>No workflow here could be edited automatically. ` +
      `<a href="#next">The step to add</a> is below.</p>`
    );
  }
  return (
    `<p>Install the <a href="/app/">Warmbuild GitHub App</a>, then add ` +
    `<code>${escapeHtml(change.actionRef)}</code> before the first build step, and ` +
    `<code>id-token: write</code>, in ${edited === 1 ? "this file" : `these ${edited} files`} ` +
    `of <code>${escapeHtml(change.defaultBranch)}</code> (the workflows that ran on macOS):</p>`
  );
};

/** The section, or nothing when no workflow file could be read. */
export const changeHtml = (change: CheckupChange | undefined) =>
  change === undefined || (change.files.length === 0 && change.unknowns.length === 0)
    ? ""
    : `<section class="checkup-change" id="change" aria-labelledby="change-title">` +
      `<h3 id="change-title">The change to make</h3>` +
      intro(change) +
      change.files.map(fileHtml).join("") +
      unknownsHtml(change.unknowns) +
      `</section>`;
