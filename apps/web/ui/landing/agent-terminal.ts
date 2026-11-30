// Prints the agents terminal (content/agent-terminal.ts) line by line when it scrolls into view,
// like a command's output arriving. Called only when motion is allowed; without it the finished
// output simply shows.

/** The pause between two printed lines: quick enough to read as output, slow enough to follow. */
const LINE_MS = 90;
/** How much of the terminal shows before it starts printing. */
const START_VISIBLE = 0.4;

const lines = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-line]")];

const rewind = (root: HTMLElement) => {
  for (const line of lines(root)) {
    line.toggleAttribute("data-off", true);
  }
};

const print = (root: HTMLElement) => {
  lines(root).forEach((line, index) => {
    setTimeout(() => line.removeAttribute("data-off"), index * LINE_MS);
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
