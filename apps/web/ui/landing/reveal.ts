// Groups of cards rise into place, one after another, the first time they scroll into view
// (landing.css, "Reveal"). Called only when motion is allowed, so without it nothing is hidden.

/** How much of a group shows before it rises, so the motion is seen rather than missed. */
const REVEAL_VISIBLE = 0.2;

const arm = (group: HTMLElement) => {
  [...group.children].forEach((child, index) => {
    if (child instanceof HTMLElement) child.style.setProperty("--i", String(index));
  });
  group.toggleAttribute("data-armed", true);
};

export const playReveals = () => {
  const groups = [...document.querySelectorAll<HTMLElement>("[data-reveal]")];
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries.filter((item) => item.isIntersecting)) {
        entry.target.toggleAttribute("data-in", true);
        observer.unobserve(entry.target);
      }
    },
    { threshold: REVEAL_VISIBLE },
  );
  for (const group of groups) {
    arm(group);
    observer.observe(group);
  }
};
