// Setup instructions shown on the landing page (#setup) and on /docs/. One source for both: the
// build renders them into the static HTML (see vite.config.ts), so they need no JavaScript.
// Content owner: the dev-cache work (t22). Wording rules: say what each piece does; no speed claims;
// no names of the infrastructure behind the service.

export const ACTION_VERSION = "v1.14.2";
export const SITE = "https://warmbuild.dev";
export const MCP_URL = "https://mcp.warmbuild.dev/mcp";
/** Where people write with a question or a problem: shown in the footer, the FAQ and llms.txt. */
export const SUPPORT_EMAIL = "support@warmbuild.dev";

export interface SetupBlock {
  readonly id: string;
  readonly title: string;
  /** One or two sentences: what this piece does. */
  readonly intro: string;
  /** Shown in the code block's bar. */
  readonly file: string;
  readonly code: string;
  /** 1-based lines to mark as added (for the workflow). */
  readonly added?: ReadonlyArray<number>;
  /** Short facts under the block. Inline `code` in backticks. */
  readonly notes: ReadonlyArray<string>;
}

export const SETUP: ReadonlyArray<SetupBlock> = [
  {
    id: "ci",
    title: "CI: the GitHub Action",
    intro:
      "Add one step before xcodebuild. The Action starts a cache server and exports XCODE_XCCONFIG_FILE, so xcodebuild stays unchanged. Pushes to the default branch write; everything else reads.",
    file: ".github/workflows/build.yml",
    code: `permissions:
  id-token: write
  contents: read
jobs:
  build:
    runs-on: macos-26
    steps:
      - uses: actions/checkout@v5
      - uses: warmbuild/action@${ACTION_VERSION}
        with:
          select-tests: true   # optional
      - run: xcodebuild build -scheme App -destination 'generic/platform=iOS Simulator'`,
    added: [2, 9, 10, 11],
    notes: [
      "`id-token: write` lets the Action sign in with the job's GitHub OIDC token; there is no secret to paste.",
      "Optional: `select-tests: true` selects the tests a pull request can reach; pushes and other events run everything. Pass `$WARMBUILD_ONLY_TESTING` to `xcodebuild test`.",
      "If `actions/checkout` uses `path:`, set the Action's `workspace:` input to that folder; otherwise the Swift package cache and the CI report cannot find the checkout.",
      "Select the Xcode before the Action step (for example `sudo xcode-select -s /Applications/Xcode_27.2.app`, or `maxim-lobanov/setup-xcode`): the cache settings follow the Xcode in use when `xcodebuild` runs, and Xcode 26 and later are supported. Runners need Node 24 for actions (GitHub-hosted runners have it).",
      'A pull request from a fork gets no OIDC token from GitHub, so the Action prints one notice ("fork pull request: GitHub gives it no OIDC token, so this build runs without the cache"), the job summary says the cache was not used, and the build runs as without Warmbuild. The job stays green. A job missing `id-token: write` gets a warning that names it.',
      "After the job, the summary shows hits, misses and where the job's time went; the dashboard keeps the history per repository.",
      "On a fresh runner, the cache fetches what the last build of the same job used before Xcode asks for it, and puts back the Swift packages that build resolved (`packages: false` turns that off). Both need GitHub OIDC: a job that signs in with the `token` input gets entries only as Xcode asks. A matrix names each build with the `build` input.",
      "On pull requests the Action times Swift type-checking in the targets the change touches, and the CI report names the slowest functions. Those targets compile without the cache in that job; `typecheck: false` turns the timing off.",
      "Reading the test results takes at most `report-budget` seconds (90); run `xcrun simctl shutdown all` after the tests so a busy Simulator does not slow it down.",
      "Optional: the `warmbuild/action/test-cache` step between `build-for-testing` and `test-without-building` skips test targets whose built products passed before (see the Action's README).",
    ],
  },
  {
    id: "mac",
    title: "Mac: the CLI",
    intro: "Local Xcode builds read what CI compiled on the default branch. Laptops only read.",
    file: "Terminal",
    code: `cd your-app
curl -fsSL ${SITE}/install.sh | sh`,
    notes: [
      "Needs macOS, nothing else: the CLI is one binary for Apple silicon or Intel. The installer checks it against its published SHA-256, installs it to `~/.warmbuild/bin` without sudo and links `warmbuild` into `~/.local/bin`. Then it signs you in and starts the cache for this repository. Run it again to update.",
      "Sign-in opens GitHub in the browser and asks for a code. When you can use several accounts (your own and an organisation's), it then asks which one.",
      "The cache keeps running after a reboot. The Xcode app gets `XCODE_XCCONFIG_FILE` from launchd; if Xcode was already open, reopen it once. For `xcodebuild` in a shell, `start` asks to add one `export XCODE_XCCONFIG_FILE=…` line to `~/.zshrc`.",
      "`warmbuild start` also says whether CI has filled the cache for this repository and this Mac's Xcode version. If not, a push to the default branch with the Action fills it.",
      "Each `warmbuild run -- xcodebuild …` ends with a line such as `1,840 of 1,871 compile tasks from the cache, about −4 min (estimate)`. `warmbuild status` shows the same for the last build.",
      "Swift files hit what CI compiled only on Xcode 27. Xcode 26 puts the checkout and DerivedData paths into Swift's keys, so on a Mac only its C and Objective-C modules hit. `start` can also add `#include? \"warmbuild.local.xcconfig\"` to the project's xcconfig. That covers the project's own targets, not its Swift packages, and Macs without Warmbuild build as before.",
      "`warmbuild doctor` explains a low hit rate and prints the fix. The CLI updates itself daily; `warmbuild update` does it now.",
      "The Mac's own store in `~/.warmbuild/store` is capped at 10 GiB and drops the least recently used files first. On APFS, worktrees share the disk blocks of large outputs.",
      "`warmbuild stop` turns it off. Every command and its flags: [CLI commands](/docs/cli/).",
    ],
  },
  {
    id: "agents",
    title: "Coding agents: the skill",
    intro:
      "Tells coding agents what the warmbuild commands do: status, start/stop, hits and misses, test selection, and the CI report commands (builds, report, findings, why-miss, tests --slow/--flaky).",
    file: "Claude Code",
    code: `mkdir -p ~/.claude/skills/warmbuild && curl -fsSL \\
  https://raw.githubusercontent.com/warmbuild/action/${ACTION_VERSION}/skills/warmbuild/SKILL.md \\
  -o ~/.claude/skills/warmbuild/SKILL.md`,
    notes: [
      "For one repository, use `.claude/skills/warmbuild/` instead.",
      "Any agent: `npx skills add warmbuild/action` (the open skills CLI) finds the skill in the Action's repository and installs it for Claude Code, Codex, Cursor and others.",
      `For other agents (Codex, Cursor), paste [the AGENTS.md snippet](https://github.com/warmbuild/action/blob/${ACTION_VERSION}/skills/warmbuild/AGENTS-snippet.md) into AGENTS.md.`,
      `No shell (Claude on the web, cloud agents)? Add the MCP server \`${MCP_URL}\` ([how](/docs/agents/#mcp)).`,
    ],
  },
];
