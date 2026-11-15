import "../site/site.css";
import "./landing.css";
import "../site/site.ts";
import { track } from "../site/track.ts";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const belowFold = (el: Element) => el.getBoundingClientRect().top >= innerHeight;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** Calls `fn` once, when `el` first scrolls into view. */
const onceVisible = (el: Element, fn: () => void, threshold = 0.35) => {
  const io = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      fn();
    },
    { threshold },
  );
  io.observe(el);
};

// Scroll reveals. Only what starts below the fold is hidden, so nothing on the first screen blinks.
if (!reduced) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  // All reads first, then all writes, so marking them costs one layout.
  const later = [...document.querySelectorAll("[data-reveal]")].filter(belowFold);
  for (const el of later) {
    el.classList.add("reveal");
    io.observe(el);
  }
}

// Count-ups. The HTML holds the final value, which is what shows without motion or script.
const counters = reduced ? [] : [...document.querySelectorAll<HTMLElement>("[data-count]")].filter(belowFold).map((el) => [el, el.getBoundingClientRect().width] as const);
for (const [el, width] of counters) {
  const to = Number(el.dataset.count);
  const dec = Number(el.dataset.dec ?? 0);
  // Hold the final width, so the figure counting up never moves the text after it.
  el.style.display = "inline-block";
  el.style.minWidth = `${width}px`;
  el.style.textAlign = "right";
  el.textContent = (0).toFixed(dec);
  onceVisible(el, () => {
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 1400);
      el.textContent = (to * easeOut(t)).toFixed(dec);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

// The hero's cache visual. The page paints its finished state (both builds done); after a pause it
// replays: the cold build compiles every square, then the warm build lights the same squares from
// the cache in the measured fraction of the time. Only colours and transforms change, never size.
{
  const panel = document.querySelector<HTMLElement>("[data-heat]");
  if (panel && !reduced) {
    const rows = [...panel.querySelectorAll<HTMLElement>(".heat-row")].map((row) => ({
      row,
      cells: [...row.querySelectorAll<HTMLElement>(".heat-grid i")],
      fill: row.querySelector<HTMLElement>(".heat-fill")!,
      figures: [...row.querySelectorAll<HTMLElement>("b[data-to]")],
    }));
    const delta = panel.querySelector<HTMLElement>("[data-delta]")!;
    const COLD_MS = 3600;
    const [cold, warm] = rows as [(typeof rows)[0], (typeof rows)[0]];
    const warmMs = COLD_MS * (Number(warm.figures.at(-1)!.dataset.to) / Number(cold.figures.at(-1)!.dataset.to));

    // A fixed shuffle, so parallel compile tasks finish in a believable, repeatable order.
    const order = (n: number, seed: number) => {
      const a = Array.from({ length: n }, (_, i) => i);
      let s = seed;
      for (let i = n - 1; i > 0; i--) {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        const j = s % (i + 1);
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      return a;
    };
    const coldOrder = order(cold.cells.length, 7);
    // Hits arrive as a sweep from the top left; misses compile last.
    const warmOrder = warm.cells
      .map((c, i) => ({ i, at: c.hasAttribute("data-miss") ? 2 : ((i % 24) + Math.floor(i / 24) * 3) / 36 + ((i * 37) % 11) / 60 }))
      .sort((a, b) => a.at - b.at)
      .map((x) => x.i);

    let inView = true;
    let token = 0;
    const play = (row: (typeof rows)[0], seq: number[], ms: number, me: number) =>
      new Promise<void>((done) => {
        const start = performance.now();
        let lit = 0;
        const tick = (now: number) => {
          if (me !== token) return done();
          const t = Math.min(1, (now - start) / ms);
          const target = Math.round(t * seq.length);
          for (; lit < target; lit++) row.cells[seq[lit]!]!.classList.add("on");
          row.fill.style.setProperty("--p", String(t * Number(row.fill.style.getPropertyValue("--to"))));
          for (const f of row.figures) {
            const to = Number(f.dataset.to);
            // The hit rate settles as lookups come in; the clock runs with the build.
            f.textContent = String(f.closest(".heat-hits") ? Math.round(to * Math.min(1, t * 1.15)) : Math.round(to * t));
          }
          if (t < 1) requestAnimationFrame(tick);
          else done();
        };
        requestAnimationFrame(tick);
      });
    const reset = () => {
      for (const r of rows) {
        for (const c of r.cells) c.classList.remove("on");
        r.fill.style.setProperty("--p", "0");
        for (const f of r.figures) f.textContent = "0";
        delete r.row.dataset.done;
      }
      delta.classList.remove("on");
    };
    const waitVisible = async (me: number) => {
      while ((!inView || document.hidden) && me === token) await sleep(250);
    };
    const loop = async () => {
      const me = ++token;
      await sleep(1800);
      while (me === token) {
        await waitVisible(me);
        panel.dataset.run = "";
        reset();
        await sleep(500);
        await play(cold, coldOrder, COLD_MS, me);
        cold.row.dataset.done = "";
        await sleep(450);
        await play(warm, warmOrder, warmMs, me);
        warm.row.dataset.done = "";
        delta.classList.add("on");
        await sleep(5200);
      }
    };
    new IntersectionObserver((entries) => (inView = entries.some((e) => e.isIntersecting))).observe(panel);
    void loop();
  }
}

// The agent terminal types its session once when it scrolls into view. Lines keep their space while
// hidden, so the box never changes size.
for (const term of document.querySelectorAll<HTMLElement>("[data-term]")) {
  const lines = [...term.querySelectorAll<HTMLElement>(".tl")];
  const replay = term.querySelector<HTMLButtonElement>("[data-term-replay]");
  let run = 0;
  const play = async () => {
    const me = ++run;
    term.dataset.playing = "";
    if (replay) replay.hidden = true;
    for (const l of lines) l.classList.remove("on", "cur");
    for (const l of lines) {
      if (me !== run) return;
      const cmd = l.hasAttribute("data-cmd");
      l.classList.add("on", "cur");
      await sleep(cmd ? 900 : l.textContent?.trim() ? 140 : 260);
      l.classList.remove("cur");
    }
    delete term.dataset.playing;
    if (replay) replay.hidden = false;
  };
  replay?.addEventListener("click", () => void play());
  if (reduced || !belowFold(term)) continue;
  term.dataset.playing = "";
  onceVisible(term, () => void play(), 0.5);
}

// Sign-up clicks for the Growth funnel.
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="/app/"]')) {
  link.addEventListener("click", () => track("cta_click"));
}

// Arrived through an invite link (/r/<code> redirects here with ?invite=). A toast, not a banner,
// so the first screen doesn't move.
const showInviteToast = () => {
  const code = new URLSearchParams(location.search).get("invite");
  if (!code) return;
  const toast = document.createElement("p");
  toast.className = "invite-toast";
  toast.setAttribute("role", "status");
  toast.textContent = "Invite applied: sign in and install the GitHub App, and your account is ready.";
  document.body.append(toast);
  history.replaceState(null, "", location.pathname + location.hash);
};
showInviteToast();

// Dashboard shots: two tabs, arrow keys move between them.
{
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("[data-shot]")];
  const select = (tab: HTMLButtonElement) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls") ?? "")!.hidden = !on;
    }
  };
  for (const [i, t] of tabs.entries()) {
    t.addEventListener("click", () => select(t));
    t.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
      select(next);
      next.focus();
    });
  }
}
