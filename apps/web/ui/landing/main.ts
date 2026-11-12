import "./landing.css";
import { startFire } from "./fire.ts";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = <T extends Element>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
const $$ = <T extends Element>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];

/** Calls `fn` once, the first time `el` is mostly on screen. */
const onceVisible = (el: Element, fn: () => void, threshold = 0.35) => {
  const io = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        fn();
      }
    },
    { threshold },
  );
  io.observe(el);
};

const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);

// Fire: after first paint so the headline (LCP) never waits for shader compilation.
const idle = (fn: () => void) => ("requestIdleCallback" in window ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 200));
idle(() => {
  const hero = $<HTMLCanvasElement>("#hero-fire");
  const end = $<HTMLCanvasElement>("#end-fire");
  if (hero && !startFire(hero, { heat: 1, scale: 0.5 })) document.documentElement.classList.add("no-gl");
  if (end) startFire(end, { heat: 0.85, burst: true, scale: 0.5 });
});

// Scroll reveals.
{
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
  );
  for (const el of $$(".reveal")) io.observe(el);
}

// Counters.
for (const el of $$<HTMLElement>("[data-count]")) {
  const to = Number(el.dataset.count);
  if (reduced || to === 0) continue;
  el.textContent = "0";
  onceVisible(el, () => {
    const start = performance.now();
    const dur = 1400;
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / dur);
      el.textContent = String(Math.round(to * easeOut(k)));
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

// The build race: 521 s cold vs 265 s warm, 521 s of build = 7 s on screen.
{
  const race = $<HTMLElement>("[data-race]");
  if (race) {
    const CELLS = 84;
    const lanes = $$<HTMLElement>(".lane", race).map((lane) => {
      const cells = $<HTMLElement>("[data-cells]", lane)!;
      const frag = document.createDocumentFragment();
      // A fixed shuffle so cells light up scattered, like parallel compile tasks.
      const order = Array.from({ length: CELLS }, (_, i) => i).sort((a, b) => ((a * 37) % 89) - ((b * 37) % 89));
      const items = Array.from({ length: CELLS }, () => frag.appendChild(document.createElement("i")));
      cells.append(frag);
      const clock = $<HTMLElement>("[data-clock]", lane)!;
      return { lane, items: order.map((i) => items[i]!), clock, bar: $<HTMLElement>(".track i", lane)!, total: Number(clock.dataset.clock) };
    });
    const SCALE = 7000 / 521;
    let raf = 0;
    const render = (elapsedMs: number) => {
      const sim = elapsedMs / SCALE;
      for (const l of lanes) {
        const k = Math.min(1, sim / l.total);
        l.bar.style.transform = `scaleX(${k})`;
        l.clock.textContent = String(Math.min(l.total, Math.floor(sim)));
        const lit = Math.floor(k * CELLS);
        l.items.forEach((c, i) => c.classList.toggle("on", i < lit));
        l.lane.classList.toggle("done", k >= 1);
      }
      return sim < 521;
    };
    const play = () => {
      cancelAnimationFrame(raf);
      race.classList.add("running");
      const start = performance.now();
      const tick = (now: number) => {
        if (render(now - start)) raf = requestAnimationFrame(tick);
        else race.classList.remove("running");
      };
      raf = requestAnimationFrame(tick);
    };
    if (reduced) render(521 * SCALE);
    else {
      render(0);
      onceVisible(race, play, 0.45);
    }
    $("[data-replay]", race)?.addEventListener("click", () => (reduced ? render(521 * SCALE) : play()));
  }
}

// The workflow: type the two added lines, then ignite them.
{
  const term = $<HTMLElement>("[data-term]");
  if (term) {
    const lines = $$<HTMLElement>("[data-type]", term);
    let copyText = $("code", term)!.textContent!;
    const saved = lines.map((l) => l.innerHTML);
    // The Action reference differs per stage: the web Worker knows it.
    const fallbackRef = $("#action-ref")?.textContent ?? "";
    fetch("/api/cli/config")
      .then((r) => (r.ok ? (r.json() as Promise<{ actionRef?: string }>) : undefined))
      .then((c) => {
        const ref = c?.actionRef;
        if (!ref || !fallbackRef || ref === fallbackRef) return;
        copyText = copyText.replace(fallbackRef, ref);
        const safe = ref.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
        saved.forEach((html, i) => (saved[i] = html.replace(fallbackRef, safe)));
        const live = $("#action-ref");
        if (live) live.textContent = ref;
      })
      .catch(() => {});
    if (!reduced) {
      for (const l of lines) {
        l.style.minHeight = "1lh";
        l.textContent = "";
      }
      onceVisible(term, async () => {
        for (const [i, line] of lines.entries()) {
          const html = saved[i]!;
          const holder = document.createElement("span");
          holder.innerHTML = html;
          const full = holder.textContent!;
          const indent = full.length - full.trimStart().length;
          line.classList.add("typing");
          for (let n = indent; n <= full.length; n++) {
            line.textContent = full.slice(0, n);
            await new Promise((r) => setTimeout(r, 20 + Math.random() * 30));
          }
          line.innerHTML = saved[i]!;
          line.classList.remove("typing");
          line.classList.add("lit");
          await new Promise((r) => setTimeout(r, 220));
        }
        term.classList.add("ignited");
      });
    } else {
      for (const l of lines) l.classList.add("lit");
      term.classList.add("ignited");
    }
    const btn = $<HTMLButtonElement>("[data-copy]", term)!;
    const label = $<HTMLElement>("[data-copy-label]", btn)!;
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(copyText);
        label.textContent = "Copied";
      } catch {
        label.textContent = "Press ⌘C";
        const range = document.createRange();
        range.selectNodeContents($("code", term)!);
        getSelection()?.removeAllRanges();
        getSelection()?.addRange(range);
      }
      btn.classList.add("ok");
      setTimeout(() => {
        label.textContent = "Copy";
        btn.classList.remove("ok");
      }, 1800);
    });
  }
}

// SMIL diagram animations: hold still with reduced motion, pause when off screen.
for (const svg of $$<SVGSVGElement>("svg.diag")) {
  if (reduced) {
    svg.pauseAnimations();
    continue;
  }
  new IntersectionObserver(([e]) => (e!.isIntersecting ? svg.unpauseAnimations() : svg.pauseAnimations())).observe(svg);
}

// The nav gets a backdrop once the page scrolls.
{
  const nav = $<HTMLElement>(".nav");
  const sync = () => nav?.classList.toggle("scrolled", scrollY > 24);
  addEventListener("scroll", sync, { passive: true });
  sync();
}
