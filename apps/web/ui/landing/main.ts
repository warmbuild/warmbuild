import "../site/site.css";
import "../site/site.ts";
import { startFire } from "./fire.ts";

// The fire behind the hero: started after first paint, so the headline never waits for the shader.
// Full-bleed, so it draws at a third of the CSS size within a pixel budget, and moves slowly.
const idle = (fn: () => void) => ("requestIdleCallback" in window ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 200));
idle(() => {
  const canvas = document.querySelector<HTMLCanvasElement>("#hero-fire");
  if (canvas) startFire(canvas, { heat: 0.8, scale: 0.4, budget: 260_000, speed: 0.6, burst: true });
});
