import "../site/site.css";
import "../site/site.ts";
import { startFire } from "./fire.ts";

// The fire under the hero's workflow: after first paint, so the headline never waits for the shader.
const idle = (fn: () => void) => ("requestIdleCallback" in window ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 200));
idle(() => {
  const canvas = document.querySelector<HTMLCanvasElement>("#hero-fire");
  if (canvas) startFire(canvas, { heat: 0.75, scale: 0.5 });
});
