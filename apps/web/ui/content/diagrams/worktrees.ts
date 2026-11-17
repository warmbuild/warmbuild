// The agents section's worktrees, rendered into the landing page at build time.
//
// Five checkouts of one repository, each building for the first time. Every square is a compile
// job; most come from the cache CI filled, and each checkout compiles only the jobs its own change
// reaches. landing/worktrees.ts warms them one after another; the static frame shows them warm.

/** Jobs drawn per checkout: enough to read as a build, few enough to stay one line on a phone. */
export const TREE_JOBS = 32;

interface Worktree {
  readonly path: string;
  readonly who: string;
  /** Jobs this checkout's own change makes miss. */
  readonly misses: ReadonlyArray<number>;
}

const WORKTREES: ReadonlyArray<Worktree> = [
  { path: "shop", who: "you", misses: [] },
  { path: "shop-fix-cart", who: "Claude Code", misses: [9, 10] },
  { path: "shop-search-v2", who: "Codex", misses: [21] },
  { path: "shop-onboarding", who: "Cursor", misses: [3, 4, 27] },
  { path: "shop-review-128", who: "you", misses: [15] },
];

const renderJobs = (tree: Worktree) =>
  Array.from({ length: TREE_JOBS }, (_, job) => {
    const miss = tree.misses.includes(job);
    return `<i data-state="${miss ? "built" : "hit"}"${miss ? " data-miss" : ""}></i>`;
  }).join("");

const statusText = (tree: Worktree) => {
  const compiled = tree.misses.length;
  if (compiled === 0) return "all from the cache";
  return `${compiled} compiled`;
};

const renderTree = (tree: Worktree) =>
  `<li class="tree">` +
  `<span class="tree-path"><code>${tree.path}</code><small>${tree.who}</small></span>` +
  `<span class="tree-jobs" aria-hidden="true">${renderJobs(tree)}</span>` +
  `<span class="tree-status" data-tree-status>${statusText(tree)}</span>` +
  `</li>`;

export const worktreesHtml = () => WORKTREES.map(renderTree).join("");
