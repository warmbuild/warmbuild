// "View full prompt" in the install box: without script it opens /prompt.txt; with it, the prompt
// unfolds in place and folds back, and the link becomes a toggle button for assistive tech.

const LABELS = { open: "Hide full prompt", closed: "View full prompt" } as const;

const setOpen = (view: HTMLAnchorElement, text: HTMLElement, open: boolean) => {
  if (open) text.dataset.open = "";
  else delete text.dataset.open;
  view.setAttribute("aria-expanded", String(open));
  view.textContent = open ? LABELS.open : LABELS.closed;
};

/** Another tab hides the panel, and the unfolded prompt would keep the box at its height. */
const foldWhenHidden = (view: HTMLAnchorElement, text: HTMLElement) => {
  const panel = text.closest<HTMLElement>("[role=tabpanel]");
  if (!panel) return;
  const fold = () => {
    if (panel.hidden) setOpen(view, text, false);
  };
  new MutationObserver(fold).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
};

export const bindPromptView = (box: Element) => {
  const view = box.querySelector<HTMLAnchorElement>(".prompt-view");
  const text = box.querySelector<HTMLElement>(".prompt-text");
  if (!view || !text) return;
  view.setAttribute("role", "button");
  view.setAttribute("aria-expanded", "false");
  view.addEventListener("click", (event) => {
    event.preventDefault();
    setOpen(view, text, text.dataset.open === undefined);
  });
  foldWhenHidden(view, text);
};
