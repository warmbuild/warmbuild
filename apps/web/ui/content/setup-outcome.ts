// "What you get" under the landing page's setup steps: what happens on the first push after
// setup, and on every build after it. The times are the race's (IceCubes medians), so the page
// shows one pair of numbers throughout.
import { clockText, raceBench } from "./race.ts";

const outcomeCard = (when: string, title: string, body: string, warm: boolean) =>
  `<li class="card outcome-card"${warm ? " data-warm" : ""}>` +
  `<p class="outcome-when">${when}</p><h3>${title}</h3>${body}</li>`;

const beforeAfterHtml = () => {
  const bench = raceBench();
  return (
    `<p class="outcome-figure"><span>${clockText(bench.withoutS.median)}</span>` +
    `<i aria-hidden="true">→</i><b>${clockText(bench.cachedS.median)}</b>` +
    `<em>${bench.speedup.median.toFixed(1)}× faster on ${bench.project}</em></p>`
  );
};

export const setupOutcomeHtml = () =>
  `<p class="setup-label">What you get</p>` +
  `<ol class="outcome" data-reveal>` +
  outcomeCard(
    "The first push to the default branch",
    "The cache fills",
    `<p>The build runs as it does today and uploads what it compiled. Its job summary says ` +
      `the cache is filled.</p>`,
    false,
  ) +
  outcomeCard(
    "Every build after it",
    "Starts warm",
    beforeAfterHtml() +
      `<p>Pull requests, pushes and every Mac read the same cache. The job summary shows ` +
      `the time before and after.</p>`,
    true,
  ) +
  `</ol>`;
