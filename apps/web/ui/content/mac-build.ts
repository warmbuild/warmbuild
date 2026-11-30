// The Mac measurement (MAC_BUILD in benchmarks.ts) as the landing page's card and as the table on
// /docs/mac/. Both quote the same constants, so the page and the docs cannot drift apart.
import {
  MAC_BUILD,
  MAC_SWIFT_COMPILE,
  type MacTaskWork,
  macTasksText,
  macWorkRatio,
} from "./benchmarks.ts";
import { docsUrl } from "./docs-pages.ts";

// render.ts renders this file's docs section, so this file cannot import its helpers back.
const esc = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Text with `code` spans, the only markup the measurement's strings use. */
const inline = (text: string) => esc(text).replace(/`([^`]+)`/g, "<code>$1</code>");

/** The docs section that holds the method; the landing card links to it. */
export const MAC_MEASURED_SECTION = "mac-measured";

const START_COMMAND = "warmbuild start";

const COPY_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 5.5V3.25c0-' +
  ".97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5M3.25 " +
  "5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-" +
  '1.75v-5.5c0-.97.78-1.75 1.75-1.75Z"/></svg>';

const barRow = (run: "cold" | "warm", label: string, seconds: number) =>
  `<div class="mac-row"><span class="mac-label">${label}</span>` +
  `<div class="sb-bar" data-run="${run}"><i></i><span>${seconds} s</span></div></div>`;

/** The two CPU-work bars, scaled to the larger one, as the scoreboard scales its rows. */
const workBars = () => {
  const share = MAC_BUILD.cachedWorkS / MAC_BUILD.withoutWorkS;
  return (
    `<div class="mac-bars" style="--cold: 1; --warm: ${share.toFixed(4)}">` +
    barRow("cold", "Without Warmbuild", MAC_BUILD.withoutWorkS) +
    barRow("warm", "With Warmbuild", MAC_BUILD.cachedWorkS) +
    `</div>`
  );
};

const proofItem = (figure: string, text: string) => `<li><b>${figure}</b><span>${text}</span></li>`;

const proofList = () =>
  `<ul class="mac-proof">` +
  proofItem(macTasksText(), "compile tasks came from the cache CI filled") +
  proofItem(
    `${MAC_SWIFT_COMPILE.withoutS} s → ${MAC_SWIFT_COMPILE.cachedS} s`,
    "of Swift compiling; linking, resources and the Swift driver still run",
  ) +
  proofItem(
    `${MAC_BUILD.withoutWallS} s → ${MAC_BUILD.cachedWallS} s`,
    "wall time of one build alone: on a fast Mac, not much faster",
  ) +
  `</ul>`;

const action = () =>
  `<div class="mac-do">` +
  `<p>With the CLI installed, in the repository:</p>` +
  `<div class="code code-copy"><code tabindex="0">${START_COMMAND}</code>` +
  `<button type="button" class="copy" data-copy="${START_COMMAND}" ` +
  `aria-label="Copy the start command" title="Copy the start command">${COPY_ICON}</button>` +
  `</div><a class="more" href="/docs/mac/">Mac setup</a></div>`;

const methodNote = () =>
  `<p class="sb-note">Measured on ${esc(MAC_BUILD.app)}, ${MAC_BUILD.xcode}, ${MAC_BUILD.date}: ` +
  `${inline(MAC_BUILD.build)}. CPU work is every task of the build, summed across cores. ` +
  `<a href="${docsUrl(MAC_MEASURED_SECTION)}">How it was measured →</a></p>`;

/** The landing page's Mac card: the CPU work as bars, the proof, and the command. */
export const macBuildHtml = () =>
  `<div class="card mac" data-reveal>` +
  `<div class="mac-chart"><p class="mac-title">CPU work for one build, summed across cores ` +
  `<b>${macWorkRatio()} less</b></p>${workBars()}${proofList()}</div>` +
  `${action()}</div>` +
  methodNote();

const seconds = (task: MacTaskWork, value: number) =>
  `${task.approximate ? "about " : ""}${value} s`;

const row = (label: string, without: string, cached: string) =>
  `<tr><th scope="row">${label}</th><td>${without}</td><td>${cached}</td></tr>`;

const taskRow = (task: MacTaskWork) =>
  row(esc(task.kind), seconds(task, task.withoutS), seconds(task, task.cachedS));

/** The measurement as a table with its method, for the section on /docs/mac/. */
export const macMeasuredHtml = () =>
  `<p>Measured on ${esc(MAC_BUILD.app)}, ${MAC_BUILD.date}: ${MAC_BUILD.xcode}, Warmbuild ` +
  `client ${MAC_BUILD.client}, ${inline(MAC_BUILD.build)}. With Warmbuild, the build read the ` +
  `cache that CI had filled.</p>` +
  `<div class="tbl-wrap"><table class="tbl">` +
  `<caption class="sr-only">One Mac build with and without Warmbuild</caption>` +
  `<thead><tr><th scope="col">One build</th><th scope="col">Without Warmbuild</th>` +
  `<th scope="col">With Warmbuild</th></tr></thead><tbody>` +
  row("Wall time", `${MAC_BUILD.withoutWallS} s`, `${MAC_BUILD.cachedWallS} s`) +
  row("CPU work, all tasks", `${MAC_BUILD.withoutWorkS} s`, `${MAC_BUILD.cachedWorkS} s`) +
  MAC_BUILD.tasks.map(taskRow).join("") +
  row("Compile tasks from the cache", "none", macTasksText()) +
  `</tbody></table></div>` +
  `<p>CPU work is ${inline(MAC_BUILD.workSource)}. It fell ${macWorkRatio()}, to about half: ` +
  `Swift compiling almost disappears, while the Swift driver, App Intents metadata, linking ` +
  `and resources run as before or a little longer. Wall time barely moved, because a fast Mac ` +
  `spreads one build over many cores. The saving shows when several agents, worktrees or ` +
  `builds run at once: each does about half the work, so the Mac stays usable.</p>`;
