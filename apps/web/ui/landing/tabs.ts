// Tabs on the landing page: the install box and the dashboard shots. Markup follows the ARIA tabs
// pattern ([data-tabs] > [role=tablist] > [role=tab] with aria-controls); this only switches them.
import { prefersReducedMotion } from "./motion.ts";

const tabsOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

const panelOf = (tab: HTMLButtonElement) =>
  document.getElementById(tab.getAttribute("aria-controls") ?? "");

const show = (tabs: ReadonlyArray<HTMLButtonElement>, chosen: HTMLButtonElement) => {
  for (const tab of tabs) {
    const selected = tab === chosen;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    const panel = panelOf(tab);
    if (panel) panel.hidden = !selected;
  }
};

/** Cross-fades the switch where the browser has view transitions and motion is welcome. */
const select = (tabs: ReadonlyArray<HTMLButtonElement>, chosen: HTMLButtonElement) => {
  const animate = "startViewTransition" in document && !prefersReducedMotion();
  if (animate) document.startViewTransition(() => show(tabs, chosen));
  else show(tabs, chosen);
};

/** Left and right arrows move along the tabs and wrap around, as the ARIA pattern expects. */
const neighbour = (tabs: ReadonlyArray<HTMLButtonElement>, index: number, key: string) => {
  const step = key === "ArrowRight" ? 1 : tabs.length - 1;
  return tabs[(index + step) % tabs.length]!;
};

const bindTabs = (root: HTMLElement) => {
  const tabs = tabsOf(root);
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => select(tabs, tab));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const next = neighbour(tabs, index, event.key);
      select(tabs, next);
      next.focus();
    });
  }
};

export const bindAllTabs = () => {
  for (const root of document.querySelectorAll<HTMLElement>("[data-tabs]")) bindTabs(root);
};
