import type { Notice } from "@warmbuild/core/terminal/output";
import type { CiFill, CiFillState } from "./ci-fill.ts";
import { sameXcode, xcodeLabel } from "./xcode-version.ts";

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const HOURS_BEFORE_DAYS = 48;

export const agoText = (time: number, now: number) => {
  const elapsed = Math.max(0, now - time);
  if (elapsed < HOUR_MS) return "under an hour ago";
  if (elapsed < HOURS_BEFORE_DAYS * HOUR_MS) return `${Math.round(elapsed / HOUR_MS)} h ago`;
  return `${Math.round(elapsed / DAY_MS)} days ago`;
};

const fillHitRate = (fill: CiFill) => {
  const lookups = fill.hits + fill.misses;
  if (lookups === 0) return "";
  return `, its own hit rate ${Math.round((100 * fill.hits) / lookups)}%`;
};

const fillWhen = (fill: CiFill, now: number) => {
  const branch = fill.ref.replace(/^refs\/heads\//, "");
  const short = fill.sha.slice(0, 8);
  return `${branch} at ${short}, ${agoText(fill.createdAt, now)}${fillHitRate(fill)}`;
};

const WHAT_FILLS = "The GitHub Action warmbuild/action@v1 fills it on a push to the default branch";

const filledNotices = (
  repository: string,
  fill: CiFill,
  mine: string | undefined,
  now: number,
): ReadonlyArray<Notice> => {
  const ci = xcodeLabel(fill.xcode);
  const when = fillWhen(fill, now);
  if (!mine) {
    return [
      { mark: "ok", text: `CI has filled the cache for ${repository} with ${ci} (${when}).` },
      {
        mark: "skip",
        text:
          "Could not read this Mac's Xcode (xcodebuild -version): builds hit only with that " +
          "same Xcode version.",
      },
    ];
  }
  if (sameXcode(mine, fill.xcode)) {
    const text = `CI has filled the cache for ${repository} with ${ci}, as this Mac has (${when}).`;
    return [{ mark: "ok", text }];
  }
  return [
    {
      mark: "warn",
      text:
        `CI has filled the cache for ${repository} with ${ci} (${when}), not with this Mac's ` +
        `${xcodeLabel(mine)}: a different Xcode version never hits, so builds compile locally.`,
      more: [`Use the same Xcode as CI (xcode-select -s), or move CI to ${xcodeLabel(mine)}.`],
    },
  ];
};

const unfilledNotice = (repository: string, mine: string | undefined): Notice => {
  const xcode = mine ? `with ${xcodeLabel(mine)}, as this Mac has` : "with this Mac's Xcode";
  return {
    mark: "warn",
    text:
      `CI has not filled the cache for ${repository} yet: builds compile locally until it ` +
      "does.",
    more: [`${WHAT_FILLS}, building ${xcode}; a different Xcode version never hits.`],
  };
};

export const ciFillNotices = (state: CiFillState, now: number): ReadonlyArray<Notice> => {
  if (state.kind === "no-checkout") return [];
  if (state.kind === "not-on-github") {
    const text =
      "CI cache: this repository has no GitHub remote (origin), so CI cannot fill the cache " +
      "for it; builds use only this Mac's cache.";
    return [{ mark: "skip", text }];
  }
  if (state.kind === "signed-out") {
    const text =
      `CI cache: not signed in, so whether CI has filled it for ${state.repository} is ` +
      "unknown and nothing from CI hits. Run:";
    return [{ mark: "warn", text, command: "warmbuild login" }];
  }
  if (state.kind === "unreachable") {
    const text =
      `CI cache: could not ask Warmbuild whether CI has filled it for ${state.repository} ` +
      `(offline? ${state.reason}). warmbuild doctor checks again.`;
    return [{ mark: "skip", text }];
  }
  if (state.kind === "unfilled") return [unfilledNotice(state.repository, state.mine)];
  return filledNotices(state.repository, state.fill, state.mine, now);
};
