// The install box types its command: on load for the visible tab, and again for each tab shown.
// Every character stays in the line from the start, the untyped ones transparent, so a command
// that wraps on a phone wraps the same way at every keystroke and nothing around it moves. The
// head script marks the page `data-motion` before the first paint, and the CSS keeps the command
// hidden until this takes it over (or shows it anyway after a moment, if this never runs).

/** A quick typist: the longest command (the curl line, about 50 characters) takes about 1 s. */
const CHAR_MS = 22;
/** A beat after the tab or the page appears, so the typing is seen from its start. */
const START_MS = 180;

/** The command each element is typing now: a new run on the same element stops the old one. */
const runs = new WeakMap<HTMLElement, symbol>();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Parts {
  readonly typed: Text;
  readonly rest: HTMLSpanElement;
}

/** The command as typed text and the rest, held in place but not yet shown (the caret is CSS). */
const split = (command: HTMLElement, text: string): Parts => {
  const typed = document.createTextNode("");
  const rest = document.createElement("span");
  rest.className = "type-rest";
  rest.textContent = text;
  command.replaceChildren(typed, rest);
  return { typed, rest };
};

const typeCommand = async (command: HTMLElement) => {
  const run = Symbol("typing");
  runs.set(command, run);
  const text = command.dataset.text ?? command.textContent ?? "";
  command.dataset.text = text;
  command.dataset.typing = "";
  const parts = split(command, text);
  await wait(START_MS);
  for (let count = 1; count <= text.length; count += 1) {
    if (runs.get(command) !== run) return;
    parts.typed.data = text.slice(0, count);
    parts.rest.textContent = text.slice(count);
    await wait(CHAR_MS);
  }
  if (runs.get(command) !== run) return;
  command.textContent = text;
  delete command.dataset.typing;
};

const visibleCommand = (box: Element) =>
  box.querySelector<HTMLElement>(".install-panel:not([hidden]) .install-cmd");

const typeVisible = (box: Element) => {
  const command = visibleCommand(box);
  if (command) void typeCommand(command);
};

/** Types on load, and whenever a tab's panel is shown. */
export const bindTyping = (box: Element) => {
  typeVisible(box);
  const shown = new MutationObserver(() => typeVisible(box));
  for (const panel of box.querySelectorAll(".install-panel")) {
    shown.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  }
};
