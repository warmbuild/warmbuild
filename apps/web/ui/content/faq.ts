// The landing page's FAQ. Rendered into the static HTML, into the FAQPage JSON-LD and into
// /llms-full.txt, so the three always agree. Answers take inline `code` and [text](url).
import { BENCH_REPO, benchmarksScope, benchmarksSummary } from "./benchmarks.ts";
import { COMPARISON, PRICING } from "./pricing.ts";
import { MCP_URL, SITE, SUPPORT_EMAIL } from "./setup.ts";

export interface Faq {
  readonly id: string;
  readonly q: string;
  readonly a: string;
}

export const FAQ: ReadonlyArray<Faq> = [
  {
    id: "faq-speed-up",
    q: "How do I speed up Xcode builds on GitHub Actions?",
    a: "Most of a CI build compiles code that an earlier run already compiled, but every GitHub Actions runner starts empty. Xcode 26 and later can reuse compiler results through compilation caching, if a cache outlives the runner. Warmbuild is that cache: add `- uses: warmbuild/action@v1` before `xcodebuild`, with `permissions: id-token: write`. Pushes to the default branch fill it and pull requests read it. Test selection and the CI report cover the rest of the job. [CI setup](/docs/ci/), [what macOS minutes cost](/guides/macos-runner-cost/).",
  },
  {
    id: "faq-remote-cache",
    q: "Is there a remote compilation cache for Xcode 26?",
    a: "Yes. Xcode 26 can ask a cache service for compiler results (`COMPILATION_CACHE_ENABLE_PLUGIN`, `COMPILATION_CACHE_REMOTE_SERVICE_PATH`), but Apple ships no shared service; on its own, the cache lives in each DerivedData folder. Warmbuild is a hosted service for it: a local server on each runner and Mac, and a shared store behind it. [How Xcode 26 compilation caching works](/guides/xcode-26-compilation-caching/).",
  },
  {
    id: "faq-deriveddata",
    q: "What can I use instead of caching DerivedData with actions/cache?",
    a: "A restored DerivedData folder usually rebuilds anyway: Xcode compares file times and absolute paths, which change on every checkout, and the folder is large to save and restore. A compilation cache is keyed by the contents of each compile instead, so a new runner reuses exactly the results whose inputs did not change. [Why DerivedData caching doesn't help](/guides/deriveddata-actions-cache/).",
  },
  {
    id: "faq-what",
    q: "What exactly does Warmbuild cache?",
    a: "The outputs of Xcode 26's own compilation caching: compiler results and the action-cache entries that point to them, addressed by the hash of their contents. Each account has its own keys and nothing is shared across accounts. An entry is served for 7 days after it was written, and stored data is deleted after 14. [How the store works](/docs/security/).",
  },
  {
    id: "faq-change",
    q: "Do I have to change my xcodebuild command or project?",
    a: "No. On CI, the Action exports `XCODE_XCCONFIG_FILE`, so every later `xcodebuild` in the job uses the cache. On a Mac, `warmbuild start` gives the Xcode app the same settings through launchd. [CI setup](/docs/ci/), [Mac setup](/docs/mac/).",
  },
  {
    id: "faq-fail",
    q: "What happens when Warmbuild is down or slow?",
    a: "Xcode compiles as it would without a cache. On CI the Action prints a warning and changes nothing; on a Mac the server answers from that Mac's own cache and tries again after 5 minutes. A build never fails because of Warmbuild.",
  },
  {
    id: "faq-write",
    q: "Who writes to the cache, and who only reads?",
    a: "Pushes to each repository's default branch write. Pull requests, other branches and developers' Macs only read, unless you change the [write rules](/docs/security/#rules). Every object is checked against its hash when it is read; a mismatch is a miss.",
  },
  {
    id: "faq-code",
    q: "Does my source code leave the runner?",
    a: "Source files are not uploaded. The cache holds compiler outputs of your builds, and the CI reports hold names, durations, counts and sizes, never source or logs. The GitHub App asks for metadata, organisation members and your email address, never for code. [Security and privacy](/docs/security/).",
  },
  {
    id: "faq-requirements",
    q: "What do I need, and which Xcode versions work?",
    a: "Xcode 26 or 27. On CI: GitHub Actions, on GitHub-hosted `macos-26` runners or your own macOS runners. On a Mac: macOS; the CLI is one binary and needs no Node.js. Swift package targets use the cache like the app's own targets (for `xcodebuild` in a shell, `warmbuild start` offers to add `XCODE_XCCONFIG_FILE` to the shell's profile). On Xcode 26, Swift files hit only at the checkout path the cache was filled from (fixed on CI runners), because its Swift compiler crashes on remapped source paths; Xcode 27 hits from any path. Install the Warmbuild GitHub App on the account that owns the repositories; new accounts are approved automatically.",
  },
  {
    id: "faq-self-hosted",
    q: "Does it work on self-hosted runners?",
    a: "The Action supports them: with `permissions: id-token: write` it signs in with the job's GitHub OIDC token as on hosted runners, and where OIDC is not available it takes a Warmbuild API token in its `token` input (create one in the dashboard's settings). With a token, a fresh runner fetches entries as Xcode asks for them; fetching the last build's entries ahead of Xcode, and restoring its Swift packages, need OIDC. The runner needs Xcode 26 or later and must run Node 24 actions.",
  },
  {
    id: "faq-fork-pull-requests",
    q: "What happens on pull requests from forks?",
    a: 'GitHub gives a pull request from a fork no OIDC token and no secrets, so the Action cannot sign in. It prints one notice ("fork pull request: GitHub gives it no OIDC token, so this build runs without the cache"), says so in the job summary, and the build runs as it would without Warmbuild. The job does not fail. Pull requests from branches of the same repository read the cache as usual.',
  },
  {
    id: "faq-cocoapods",
    q: "Does it work with CocoaPods?",
    a: `Not tested yet. Warmbuild uses Xcode's own compilation cache, turned on through an xcconfig, so any project that \`xcodebuild\` builds should work, Pods included. If yours does not, write to ${SUPPORT_EMAIL}.`,
  },
  {
    id: "faq-team",
    q: "How do developers on my team get access?",
    a: "Access follows GitHub: a collaborator on a repository whose account installed the App reads that repository's cache after `warmbuild login`. GitHub is asked again every day, so removed access closes the cache within a day. Contractors without GitHub access use an invite link from the dashboard's Team tab. [For a team](https://github.com/warmbuild/action#on-a-developers-mac).",
  },
  {
    id: "faq-agents",
    q: "Does it work with git worktrees and coding agents?",
    a: `Yes. \`warmbuild start\` in one checkout maps every worktree of the repository, including ones created later, so a fresh worktree starts warm (with Xcode 27; on Xcode 26 only its C and Objective-C modules do). Agents with a shell learn the commands from the Warmbuild skill; agents without one read CI reports through the MCP server at \`${MCP_URL}\`. [Coding agents](/docs/agents/).`,
  },
  {
    id: "faq-fast",
    q: "How much faster will my builds be?",
    a: `It depends on how much of a build is compiling and how much a change touches. Measured on public apps, ${benchmarksScope()}, full builds where nothing changed: ${benchmarksSummary()}. Every compile task hit; the rest of those builds is work the cache does not serve (package resolution, asset catalogs, linking). A pull request that changes widely imported code recompiles what depends on it. [The figures and how they were measured](/#benchmarks), [the bench repository](${BENCH_REPO}).`,
  },
  {
    id: "faq-remove",
    q: "How do I remove it?",
    a: "Delete the `warmbuild/action` step from the workflow. On a Mac, `warmbuild stop` turns it off and builds run plain. To remove it, run `warmbuild stop`, then `rm -rf ~/.warmbuild ~/.local/bin/warmbuild`, and delete the `XCODE_XCCONFIG_FILE` line from `~/.zshrc` if `start` added it.",
  },
  {
    id: "faq-beta",
    q: "What does it cost during the beta?",
    a: `${PRICING.beta} [Pricing](${SITE}/#pricing).`,
  },
  { id: "faq-tuist", q: COMPARISON.question, a: COMPARISON.answer },
];

/** Inline markdown to plain text, for JSON-LD and llms.txt. */
export const plain = (s: string) =>
  s.replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1");
