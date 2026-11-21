// The /guides/ pages: one list that the build inputs, llms.txt, llms-full.txt and the sitemap are
// built from. Each guide is its own folder under ui/guides/ with an index.html.

export interface GuidePage {
  readonly slug: string;
  readonly title: string;
  /** One line for llms.txt: what a reader learns. */
  readonly description: string;
}

export const GUIDE_PAGES: ReadonlyArray<GuidePage> = [
  {
    slug: "fresh-runner-twice-as-fast",
    title: "How a fresh CI runner builds an iOS app twice as fast",
    description:
      "Why fresh runners compile from scratch, what Xcode 26 compilation caching and a remote " +
      "cache add (path maps, preload, Swift packages), and fresh-runner benchmarks with their " +
      "method and limits.",
  },
  {
    slug: "xcode-26-compilation-caching",
    title: "Xcode 26 compilation caching on GitHub Actions",
    description:
      "What Xcode 26 compilation caching is, how to turn it on for xcodebuild, why it does nothing on a fresh runner, and what sharing it between runners takes.",
  },
  {
    slug: "deriveddata-actions-cache",
    title: "Why caching DerivedData with actions/cache doesn't speed up Xcode builds",
    description:
      "Why a restored DerivedData folder still rebuilds everything (timestamps, absolute paths, size, cache rules), and what to cache instead.",
  },
  {
    slug: "macos-runner-cost",
    title: "What macOS runner minutes cost on GitHub Actions",
    description:
      "GitHub's per-minute prices for macOS runners, how included usage and rounding work, a worked monthly estimate, and the changes that cut macOS minutes.",
  },
  {
    slug: "xcode-builds-for-coding-agents",
    title: "Warm Xcode builds for coding agents",
    description:
      "Why Claude Code, Codex and Cursor sessions in fresh worktrees build cold, and a prompt that sets up a shared compilation cache for them.",
  },
];

export const guidePath = (guide: GuidePage) => `/guides/${guide.slug}/`;
