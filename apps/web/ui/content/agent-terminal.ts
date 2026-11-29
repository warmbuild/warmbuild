// The terminal in the agents section: `warmbuild status` on a repository where four coding agents
// each work in their own worktree. Every worktree's first build reads the cache CI filled, so each
// row fills with warm squares. The figures are an illustration, not a measured run; the page's
// measured numbers live in the benchmarks. landing/agent-terminal.ts prints it line by line.

/** Squares per worktree row: one per sixteenth of the build's compile tasks. */
export const WORKTREE_SQUARES = 16;

interface WorktreeBuild {
  readonly name: string;
  readonly seconds: number;
  readonly hitPercent: number;
}

const WORKTREES: ReadonlyArray<WorktreeBuild> = [
  { name: "main", seconds: 52, hitPercent: 98 },
  { name: "agent/checkout-fix", seconds: 58, hitPercent: 97 },
  { name: "agent/search-v2", seconds: 47, hitPercent: 99 },
  { name: "agent/onboarding", seconds: 64, hitPercent: 94 },
  { name: "agent/dark-mode", seconds: 55, hitPercent: 98 },
];

const NAME_WIDTH = Math.max(...WORKTREES.map((worktree) => worktree.name.length)) + 2;

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** A row's squares: warm for the share that came from the cache, the rest compiled. */
const squaresHtml = (hitPercent: number) => {
  const warm = Math.round((hitPercent / 100) * WORKTREE_SQUARES);
  return Array.from({ length: WORKTREE_SQUARES }, (_, index) =>
    index < warm ? "<i data-warm></i>" : "<i></i>",
  ).join("");
};

const rowHtml = (worktree: WorktreeBuild) =>
  `<span class="wt-line" data-line>` +
  `<span class="t-d">${worktree.name.padEnd(NAME_WIDTH)}</span>` +
  `<span class="wt-squares" aria-hidden="true">${squaresHtml(worktree.hitPercent)}</span>` +
  ` ${clock(worktree.seconds)}  <span class="t-h">${worktree.hitPercent}%</span></span>`;

const line = (html: string) => `<span class="wt-line" data-line>${html}</span>`;

export const agentTerminalHtml = () =>
  `<pre class="win-term" tabindex="0" aria-label="Example output of warmbuild status for five ` +
  `worktrees"><code>` +
  line(`<span class="t-c">$</span> warmbuild status`) +
  line(`<span class="t-d">Warmbuild</span>   1.13.1, on (read-only)`) +
  line(`<span class="t-d">Repository</span>  ~/src/shop, 5 worktrees, one cache`) +
  line("") +
  line(`<span class="t-d">${"First build".padEnd(NAME_WIDTH)}</span>` +
    `<span class="t-d">from the cache</span>`) +
  WORKTREES.map(rowHtml).join("") +
  line("") +
  line(`<span class="t-d">Last build</span>  <span class="t-h">1,840 hits</span>, 31 misses`) +
  line("") +
  line(`<span class="t-c">$</span> warmbuild why-miss Checkout`) +
  line(`<span class="t-d">Checkout</span>    OTHER_SWIFT_FLAGS differs from CI`) +
  line(`<span class="t-d">Fix</span>         move -D DEBUG_MENU to Debug.xcconfig`) +
  `</code></pre>`;
