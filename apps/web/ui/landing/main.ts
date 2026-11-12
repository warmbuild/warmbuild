import "../site/site.css";
import "../site/site.ts";
import { startFire } from "./fire.ts";
import { startViz } from "./viz.ts";

// Scroll reveals: only blocks that start below the fold are hidden, so the first screen never waits
// and nothing visible blinks out when this script runs.
{
  const blocks = [...document.querySelectorAll<HTMLElement>("[data-reveal], .parts, .example, .setup-item, .note, .facts, .price")];
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  for (const el of blocks) {
    if (el.getBoundingClientRect().top < innerHeight) continue;
    el.classList.add("reveal");
    io.observe(el);
  }
}

// The cold/warm chart and the tests grid wire themselves up now and draw when scrolled into view.
startViz();

// The fire behind the hero: started after first paint, so the headline never waits for the shader.
// Full-bleed, so it draws at a third of the CSS size within a pixel budget, and moves slowly.
const idle = (fn: () => void) => ("requestIdleCallback" in window ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 200));
idle(() => {
  const canvas = document.querySelector<HTMLCanvasElement>("#hero-fire");
  if (canvas) startFire(canvas, { heat: 0.8, scale: 0.4, budget: 260_000, speed: 0.6, burst: true });
});
