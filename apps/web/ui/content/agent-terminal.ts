// The terminal in the agents section: `warmbuild status` on a repository where coding agents each
// work in their own worktree, and every worktree's first build read the cache CI filled. The
// figures are an illustration, not a measured run; the page's measured numbers live in the
// benchmarks. The lines are the CLI's own layout (packages/client/test/landing-terminal.test.ts
// renders them with `formatStatus`), minus the fields an agent does not need here.
// landing/agent-terminal.ts prints them line by line.

import { ACTION_VERSION } from "./setup.ts";

/** The CLI's version without the tag's "v": the Action and the CLI share one version. */
const CLI_VERSION = ACTION_VERSION.replace(/^v/, "");

/** What `warmbuild status` prints for the sample, in order; the test checks each line. */
export const STATUS_SAMPLE_LINES: ReadonlyArray<string> = [
  `● Warmbuild ${CLI_VERSION}: on (read-only), pid 4182`,
  "",
  "  Account      ana (token until 2/18/2027)",
  "  Last build   2 min ago, all worktrees",
  "               hits 1840 (1795 from Warmbuild, 45 local), misses 31, hit rate 98%",
  "  Saved        1,840 of 1,871 compile tasks from the cache, about −4 min (estimate)",
  "  Worktrees    5, 5 built since the cache started",
  "               ~/src/shop: 2 min ago, hits 1840, misses 31, hit rate 98%",
  "               ~/src/checkout-fix: 6 min ago, hits 1812, misses 59, hit rate 97%",
  "               ~/src/search-v2: 9 min ago, hits 1853, misses 18, hit rate 99%",
  "               ~/src/onboarding: 14 min ago, hits 1760, misses 111, hit rate 94%",
  "               ~/src/dark-mode: 21 min ago, hits 1834, misses 37, hit rate 98%",
];

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

// The field labels dimmed; the state, the hit rates and the savings lit, as in a terminal.
const LABEL = /^( {2}[A-Z][a-z]+(?: [a-z]+)? +)/;
const HIT_RATE = /(hit rate \d+%)$/;
const STATE = /^● /;
const SAVED_TASKS = /([\d,]+)( of [\d,]+ compile tasks)/;
const SAVED_TIME = /(−\d+ min)/;

const styledLine = (text: string) =>
  escapeHtml(text)
    .replace(STATE, '<span class="t-c">●</span> ')
    .replace(LABEL, '<span class="t-d">$1</span>')
    .replace(HIT_RATE, '<span class="t-h">$1</span>')
    .replace(SAVED_TASKS, '<span class="t-h">$1</span>$2')
    .replace(SAVED_TIME, '<span class="t-h">$1</span>');

const line = (html: string) => `<span class="wt-line" data-line>${html}</span>`;

export const agentTerminalHtml = () =>
  `<pre class="win-term" tabindex="0" aria-label="Example output of warmbuild status for five ` +
  `worktrees"><code>` +
  line(`<span class="t-c">$</span> warmbuild status`) +
  STATUS_SAMPLE_LINES.map((text) => line(styledLine(text))).join("") +
  `</code></pre>`;
