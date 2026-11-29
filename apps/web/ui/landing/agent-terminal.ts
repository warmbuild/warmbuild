// Prints the agents terminal (content/agent-terminal.ts) line by line when it scrolls into view,
// and fills each worktree's squares as its row prints, so the five builds read as warm in turn.
// Called only when motion is allowed; without it the finished output simply shows.

/** The pause between two printed lines: quick enough to read as output, slow enough to follow. */
const LINE_MS = 90;
/** How long a worktree's squares take to fill: a build that came from the cache is quick. */
const FILL_MS = 520;
/** How much of the terminal shows before it starts printing. */
const START_VISIBLE = 0.4;

const fillSquares = (row: HTMLElement) => {
  const squares = [...row.querySelectorAll<HTMLElement>(".wt-squares i")];
  const step = FILL_MS / Math.max(1, squares.length);
  squares.forEach((square, index) => {
    setTimeout(() => square.removeAttribute("data-off"), index * step);
  });
};

const printLine = (line: HTMLElement) => {
  line.removeAttribute("data-off");
  if (line.querySelector(".wt-squares")) fillSquares(line);
};

const rewind = (root: HTMLElement) => {
  for (const line of root.querySelectorAll<HTMLElement>("[data-line]")) {
    line.toggleAttribute("data-off", true);
  }
  for (const square of root.querySelectorAll<HTMLElement>(".wt-squares i")) {
    square.toggleAttribute("data-off", true);
  }
};

const print = (root: HTMLElement) => {
  const lines = [...root.querySelectorAll<HTMLElement>("[data-line]")];
  lines.forEach((line, index) => {
    setTimeout(() => printLine(line), index * LINE_MS);
  });
};

export const playAgentTerminal = (root: HTMLElement) => {
  rewind(root);
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      print(root);
    },
    { threshold: START_VISIBLE },
  );
  observer.observe(root);
};
