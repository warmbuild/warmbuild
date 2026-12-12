import "../site/site.css";
import "./guides.css";
import "../site/site.ts";

// The "On this page" list marks the section being read: the last one whose top has passed the top bar.
{
  const links = new Map(
    [...document.querySelectorAll<HTMLAnchorElement>(".toc a[href^='#']")].map((a) => [
      a.hash.slice(1),
      a,
    ]),
  );
  const sections = [...links.keys()]
    .map((id) => document.getElementById(id))
    .filter((s): s is HTMLElement => s !== null);
  let current: HTMLAnchorElement | undefined;
  let queued = false;
  const update = () => {
    queued = false;
    let active: HTMLElement | undefined;
    for (const s of sections) if (s.getBoundingClientRect().top < 120) active = s;
    const a = active ? links.get(active.id) : undefined;
    if (a === current) return;
    current?.removeAttribute("aria-current");
    a?.setAttribute("aria-current", "true");
    current = a;
  };
  if (sections.length) {
    addEventListener("scroll", () => !queued && (queued = true) && requestAnimationFrame(update), {
      passive: true,
    });
    update();
  }
}
