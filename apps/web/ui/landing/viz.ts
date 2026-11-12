// The landing's two product visuals, drawn on 2D canvases: a cold-versus-warm build chart in dithered
// dots, and a grid of tests that a pull request skips, runs or finds flaky. Both start when they
// scroll into view, pause off screen and in hidden tabs, cap devicePixelRatio, and draw their final
// frame at once under reduced motion. All numbers are an illustrative example, not measurements.

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;

// A tiny seeded generator, so every visitor sees the same example.
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Surface {
  readonly ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
}

/** Sizes the canvas to its CSS box (DPR capped at 2) now, and calls back on every later resize. */
const surface = (canvas: HTMLCanvasElement, onResize: () => void): Surface | undefined => {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const s: Surface = { ctx, w: 0, h: 0 };
  const fit = (notify: boolean) => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    s.w = canvas.clientWidth;
    s.h = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(s.w * dpr));
    canvas.height = Math.max(1, Math.round(s.h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (notify) onResize();
  };
  fit(false);
  new ResizeObserver(() => fit(true)).observe(canvas);
  return s;
};

/** Runs `tick(ms since start)` on animation frames while `el` is on screen and the tab is visible. */
const loop = (el: Element, tick: (t: number) => boolean | void, onFirstShow?: () => void) => {
  let raf = 0;
  let visible = false;
  let shown = false;
  let clock = 0;
  let last = 0;
  const frame = (now: number) => {
    clock += Math.min(50, now - last);
    last = now;
    if (tick(clock) === false) {
      raf = 0;
      return;
    }
    raf = requestAnimationFrame(frame);
  };
  const run = () => {
    if (raf || !visible || document.hidden) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };
  new IntersectionObserver(([e]) => {
    visible = e!.isIntersecting;
    if (visible && !shown) {
      shown = true;
      onFirstShow?.();
    }
    if (visible) run();
    else stop();
  }, { rootMargin: "0px 0px -12% 0px" }).observe(el);
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : run()));
};

const fmt = new Intl.NumberFormat("en-US");
const duration = (s: number) => {
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return m ? `${m}m ${String(r).padStart(2, "0")}s` : `${r}s`;
};

/** Counters with data-to (and data-format="dur" | "pct" | "int") count up from zero over `ms`. */
const counter = (el: HTMLElement) => {
  const kind = el.dataset.format ?? "int";
  const show = (v: number) => {
    el.textContent = kind === "dur" ? duration(v) : kind === "pct" ? `${Math.round(v)}%` : fmt.format(Math.round(v));
  };
  return { show, to: Number(el.dataset.to ?? 0) };
};

// ─── Cold versus warm builds ────────────────────────────────────────────────────────────────────

// Twenty CI builds of the same example app, in seconds. Without a cache every build compiles it all
// again; with one, the first build fills the cache and the rest reuse it.
const COLD = [552, 538, 561, 547, 530, 566, 541, 555, 549, 536, 560, 544, 551, 539, 563, 548, 534, 557, 545, 550];
const WARM = [548, 121, 104, 112, 98, 131, 109, 101, 117, 96, 124, 107, 99, 115, 103, 128, 110, 97, 119, 106];
const TOP = 600;

// A 4x4 ordered-dither matrix: a bar's cells light up by threshold, so density fades toward its base.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

type Side = "cold" | "warm";

const drawBars = (s: Surface, side: Side, t: number, still: boolean) => {
  const { ctx, w, h } = s;
  const data = side === "cold" ? COLD : WARM;
  ctx.clearRect(0, 0, w, h);
  const pitch = w < 420 ? 4 : 5;
  const axis = 18;
  const gutter = 26;
  const plotH = h - axis;
  const cols = Math.floor((w - gutter) / pitch);
  const rows = Math.floor(plotH / pitch);
  const per = cols / data.length;

  // Faint guides at 3, 6 and 9 minutes, and the baseline.
  ctx.font = "500 10px " + getComputedStyle(document.documentElement).getPropertyValue("--mono");
  ctx.textBaseline = "bottom";
  for (const m of [3, 6, 9]) {
    const y = Math.round(plotH - (m * 60 * plotH) / TOP) + 0.5;
    ctx.fillStyle = "rgb(255 255 255 / 0.07)";
    for (let x = gutter; x < w; x += 6) ctx.fillRect(x, y, 2, 1);
    ctx.fillStyle = "rgb(255 255 255 / 0.36)";
    ctx.textBaseline = "middle";
    ctx.fillText(`${m}m`, 0, y);
  }
  ctx.fillStyle = "rgb(255 255 255 / 0.12)";
  ctx.fillRect(gutter, plotH, w - gutter, 1);
  ctx.fillStyle = "rgb(255 255 255 / 0.36)";
  ctx.textBaseline = "top";
  ctx.fillText("build 1", gutter, plotH + 5);
  const end = `build ${data.length}`;
  ctx.fillText(end, w - ctx.measureText(end).width, plotH + 5);

  const dot = pitch - (side === "cold" ? 2 : 1.5);
  for (let b = 0; b < data.length; b++) {
    const grow = still ? 1 : ease((t - 120 - b * 55) / 700);
    if (grow <= 0) continue;
    const barRows = Math.max(1, Math.round(((data[b]! / TOP) * rows) * grow));
    const c0 = Math.round(b * per);
    const c1 = Math.round((b + 1) * per) - 1;
    for (let c = c0; c < c1; c++) {
      for (let r = 0; r < barRows; r++) {
        const k = r / Math.max(1, barRows - 1); // 0 at the base, 1 at the top
        const density = 0.18 + 0.82 * k ** 0.8;
        const th = BAYER[(c & 3) * 4 + (r & 3)]!;
        const cap = r >= barRows - 2;
        if (!cap && th > density) continue;
        const x = gutter + c * pitch;
        const y = plotH - (r + 1) * pitch;
        if (side === "cold") {
          // Frost: grey-blue, a pale cap.
          const a = cap ? 0.85 : 0.25 + 0.45 * k;
          ctx.fillStyle = cap ? `rgb(200 214 228 / ${a})` : `rgb(124 140 158 / ${a})`;
          ctx.fillRect(x, y, dot, dot);
        } else {
          // Embers: deep red at the base to yellow-white at the cap, with a slow flicker.
          const flick = still ? 1 : 0.82 + 0.18 * Math.sin(t / 160 + c * 1.7 + r * 2.3);
          const g = Math.round(60 + 150 * k + (cap ? 40 : 0));
          const bl = Math.round(10 + (cap ? 120 : 40 * k));
          ctx.fillStyle = `rgb(255 ${g} ${bl} / ${(0.35 + 0.65 * k) * flick})`;
          ctx.beginPath();
          ctx.arc(x + dot / 2, y + dot / 2, dot / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
};

const startRace = (root: HTMLElement) => {
  const sides = [...root.querySelectorAll<HTMLCanvasElement>("canvas[data-side]")];
  const counters = [...root.querySelectorAll<HTMLElement>("[data-to]")].map(counter);
  const still = reduced();
  let t = still ? Infinity : 0;
  const draws = sides.map((cv) => {
    const side = cv.dataset.side as Side;
    const s = surface(cv, () => s && drawBars(s, side, t, still));
    return () => s && drawBars(s, side, t, still);
  });
  if (still) {
    for (const c of counters) c.show(c.to);
    for (const d of draws) d();
    return;
  }
  for (const c of counters) c.show(0);
  for (const d of draws) d();
  root.classList.add("live");
  const total = 120 + COLD.length * 55 + 700;
  let drawn = 0;
  loop(root, (now) => {
    // After the bars grow, the embers keep flickering at a gentler 20 fps.
    if (now > total && now - drawn < 50) return;
    drawn = now;
    t = now;
    const k = ease(now / total);
    for (const c of counters) c.show(c.to * k);
    for (const d of draws) d();
  });
};

// ─── Test selection grid ────────────────────────────────────────────────────────────────────────

const TESTS = 1200;
const SKIP = 0;
const RAN = 1;
const FLAKY = 2;

// Tests sit in modules of 8-60; a pull request reaches a few modules, and among those a few are flaky.
const modules = (() => {
  const r = rng(7);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < TESTS; ) {
    const n = Math.min(TESTS - i, 8 + Math.floor(r() * 52));
    out.push([i, n]);
    i += n;
  }
  return out;
})();

const pullRequest = (seed: number) => {
  const r = rng(seed);
  const states = new Uint8Array(TESTS);
  const picks = 2 + Math.floor(r() * 3);
  for (let p = 0; p < picks; p++) {
    const [start, n] = modules[Math.floor(r() * modules.length)]!;
    for (let i = start; i < start + n; i++) states[i] = RAN;
  }
  const ran = [...states.keys()].filter((i) => states[i] === RAN);
  const flaky = 1 + Math.floor(r() * 3);
  for (let f = 0; f < flaky && ran.length; f++) states[ran[Math.floor(r() * ran.length)]!] = FLAKY;
  const count = (v: number) => states.reduce((a, s) => a + (s === v ? 1 : 0), 0);
  return { states, skipped: count(SKIP), ran: count(RAN) + count(FLAKY), flaky: count(FLAKY) };
};

export const FIRST_PR = 3;

const startTests = (root: HTMLElement) => {
  const canvas = root.querySelector<HTMLCanvasElement>("canvas");
  const [cSkip, cRan, cFlaky] = ["skipped", "ran", "flaky"].map((k) => counter(root.querySelector<HTMLElement>(`[data-count="${k}"]`)!));
  if (!canvas || !cSkip || !cRan || !cFlaky) return;
  const still = reduced();
  const CYCLE = 5200;
  const SWEEP = 1400;
  let pr = 0;
  let prev = new Uint8Array(TESTS);
  let cur = pullRequest(FIRST_PR);
  let t = still ? SWEEP : 0;

  const layout = (w: number) => (w < 640 ? { cols: 40, rows: 30 } : { cols: 60, rows: 20 });

  const draw = (s: Surface) => {
    const { ctx, w, h } = s;
    const { cols, rows } = layout(w);
    ctx.clearRect(0, 0, w, h);
    const bands = rows / 5;
    const pitch = Math.min(w / cols, h / (rows + (bands - 1) * 0.8));
    const size = Math.max(2, pitch * (pitch > 12 ? 0.74 : 0.7));
    const ox = (w - pitch * cols) / 2;
    const sweep = Math.min(1, t / SWEEP);
    const front = sweep * (cols + 6);
    for (let i = 0; i < TESTS; i++) {
      // Tests fill bands five rows tall, column by column, so a module reads as a block.
      const band = Math.floor(i / (cols * 5));
      const j = i % (cols * 5);
      const col = Math.floor(j / 5);
      const row = band * 5 + (j % 5);
      // The sweep moves column by column; a cell takes its new state as the front passes it.
      const passed = front - col - (row / rows) * 4;
      const state = passed > 0 ? cur.states[i]! : prev[i]!;
      const flash = passed > 0 && passed < 3 && state !== SKIP ? 1 - passed / 3 : 0;
      const x = ox + col * pitch;
      const y = (row + band * 0.8) * pitch;
      if (state === SKIP) {
        ctx.fillStyle = "rgb(255 255 255 / 0.07)";
      } else if (state === RAN) {
        const v = 0.78 + 0.22 * Math.sin(i * 12.9898);
        ctx.fillStyle = flash ? `rgb(255 ${Math.round(200 + 50 * flash)} ${Math.round(120 + 100 * flash)})` : `rgb(${Math.round(249 * v)} ${Math.round(115 * v)} 22)`;
      } else {
        const pulse = still ? 1 : 0.75 + 0.25 * Math.sin(t / 140 + i);
        ctx.fillStyle = `rgb(255 226 150 / ${pulse})`;
        ctx.shadowColor = "rgb(255 190 90 / 0.9)";
        ctx.shadowBlur = 10;
      }
      ctx.fillRect(x, y, size, size);
      ctx.shadowBlur = 0;
    }
    // The scan line itself, a thin hot edge.
    if (!still && sweep < 1) {
      const x = ox + Math.min(cols, front) * pitch;
      const grad = ctx.createLinearGradient(x - 40, 0, x, 0);
      grad.addColorStop(0, "rgb(249 115 22 / 0)");
      grad.addColorStop(1, "rgb(255 170 80 / 0.28)");
      ctx.fillStyle = grad;
      ctx.fillRect(x - 40, 0, 40, h);
    }
  };

  const s = surface(canvas, () => s && draw(s));
  if (!s) return;
  const counts = (k: number, from: { skipped: number; ran: number; flaky: number }) => {
    cSkip.show(from.skipped + (cur.skipped - from.skipped) * k);
    cRan.show(from.ran + (cur.ran - from.ran) * k);
    cFlaky.show(from.flaky + (cur.flaky - from.flaky) * k);
  };
  if (still) {
    counts(1, cur);
    draw(s);
    return;
  }
  let from = { skipped: 0, ran: 0, flaky: 0 };
  counts(0, from);
  draw(s);
  root.classList.add("live");
  let cycleStart = 0;
  loop(root, (now) => {
    if (now - cycleStart > CYCLE) {
      // The next pull request.
      from = { skipped: cur.skipped, ran: cur.ran, flaky: cur.flaky };
      prev = cur.states;
      cur = pullRequest(FIRST_PR + ++pr);
      cycleStart = now;
    }
    t = now - cycleStart;
    counts(ease(t / SWEEP), from);
    draw(s);
  });
};

export const startViz = () => {
  for (const el of document.querySelectorAll<HTMLElement>("[data-viz='race']")) startRace(el);
  for (const el of document.querySelectorAll<HTMLElement>("[data-viz='tests']")) startTests(el);
};

/** For the static HTML and tests: the first pull request the grid shows. */
export const firstPullRequest = () => {
  const { skipped, ran, flaky } = pullRequest(FIRST_PR);
  return { skipped, ran, flaky };
};
