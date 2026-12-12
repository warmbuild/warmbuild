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
