// Plays the agents section's worktrees (content/diagrams/worktrees.ts draws them).
//
// The checkouts start cold, then each one's first build runs: its jobs warm from the cache in a
// quick sweep and the few its own change reached compile last. They start a moment apart, as
// agents opening worktrees would.
import { bindToViewport, SceneClock } from "./motion.ts";

const TREE_STAGGER_MS = 380;
const HIT_STAGGER_MS = 22;
const COMPILE_MS = 700;
const HOLD_MS = 4200;
const COLD_MS = 900;

interface Tree {
  readonly jobs: ReadonlyArray<HTMLElement>;
  readonly status: HTMLElement;
  readonly finalStatus: string;
}

const readTrees = (root: HTMLElement): Tree[] =>
  [...root.querySelectorAll<HTMLElement>(".tree")].map((tree) => {
    const status = tree.querySelector<HTMLElement>("[data-tree-status]")!;
    return {
      jobs: [...tree.querySelectorAll<HTMLElement>(".tree-jobs i")],
      status,
      finalStatus: status.textContent ?? "",
    };
  });

const coolAll = (trees: ReadonlyArray<Tree>) => {
  for (const tree of trees) {
    for (const job of tree.jobs) job.dataset.state = "cold";
    tree.status.textContent = "not built yet";
  }
};

const buildTree = async (clock: SceneClock, tree: Tree) => {
  tree.status.textContent = "first build…";
  for (const job of tree.jobs) {
    if (job.hasAttribute("data-miss")) continue;
    job.dataset.state = "hit";
    await clock.wait(HIT_STAGGER_MS);
  }
  await clock.wait(COMPILE_MS);
  for (const job of tree.jobs) {
    if (job.hasAttribute("data-miss")) job.dataset.state = "built";
  }
  tree.status.textContent = tree.finalStatus;
};

const tell = async (clock: SceneClock, trees: ReadonlyArray<Tree>) => {
  await clock.wait(HOLD_MS);
  while (true) {
    coolAll(trees);
    await clock.wait(COLD_MS);
    const builds = trees.map(async (tree, order) => {
      await clock.wait(order * TREE_STAGGER_MS);
      await buildTree(clock, tree);
    });
    await Promise.all(builds);
    await clock.wait(HOLD_MS);
  }
};

export const playWorktrees = (root: HTMLElement) => {
  const clock = new SceneClock();
  bindToViewport(root, clock);
  void tell(clock, readTrees(root));
};
