import "../site/site.css";
import "../site/site.ts";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const belowFold = (el: Element) => el.getBoundingClientRect().top >= innerHeight;

// Scroll reveals: only blocks that start below the fold are hidden, so the first screen never waits
// and nothing visible blinks out when this script runs.
{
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
  for (const el of document.querySelectorAll(".cap-in, .block-in, .close-in")) {
    if (!belowFold(el)) continue;
    el.classList.add("reveal");
    io.observe(el);
  }
}

// The terminal plays its session once when it scrolls into view: a command, then its output line by
// line. Every line keeps its space while hidden, so the box never changes size. With reduced motion,
// or when it is already on screen at load, the whole session simply shows.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (const term of document.querySelectorAll<HTMLElement>("[data-term]")) {
  const lines = [...term.querySelectorAll<HTMLElement>(".tl")];
  const replay = term.querySelector<HTMLButtonElement>("[data-term-replay]");
  let run = 0;
  const play = async () => {
    const me = ++run;
    term.dataset.playing = "";
    for (const l of lines) l.classList.remove("on", "cur");
    for (const l of lines) {
      if (me !== run) return;
      const cmd = l.hasAttribute("data-cmd");
      l.classList.add("on", "cur");
      await sleep(cmd ? 700 : l.textContent?.trim() ? 110 : 220);
      l.classList.remove("cur");
    }
    delete term.dataset.playing;
    if (replay) replay.hidden = false;
  };
  replay?.addEventListener("click", () => void play());
  if (reduced || !belowFold(term)) {
    if (replay) replay.hidden = reduced;
    continue;
  }
  term.dataset.playing = "";
  const io = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      void play();
    },
    { threshold: 0.5 },
  );
  io.observe(term);
}
