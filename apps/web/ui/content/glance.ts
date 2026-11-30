// The block under each docs page's title: what the reader does (one to three steps) and what they
// get. The build renders it at `<!--glance:SLUG-->` (render.ts). Wording rules: a step is one short
// line with at most one command; a figure comes from the measured list (benchmarks.ts), never from
// anywhere else, and a page without a measured figure says its outcome in words only.
import { BENCHMARKS, speedupRange } from "./benchmarks.ts";
import { ACTION_VERSION, MCP_URL, SITE } from "./setup.ts";

export interface GlanceCode {
  /** Shown in the code block's bar and in the Markdown twin's fence. */
  readonly name: string;
  readonly code: string;
}

export interface GlanceStep {
  /** One short line. Inline `code` and [links](url). */
  readonly text: string;
  readonly code?: GlanceCode;
}

export interface GlanceFigure {
  /** The number itself, such as "1.9–3.5×". */
  readonly value: string;
  /** What the number measured. Inline `code` and [links](url). */
  readonly text: string;
}

export interface Glance {
  readonly steps: ReadonlyArray<GlanceStep>;
  /** One or two sentences: what the reader has once the steps are done. */
  readonly outcome: string;
  readonly figure?: GlanceFigure;
}

/** More steps no longer fit in one look; the page's own sections carry the rest. */
export const MAX_GLANCE_STEPS = 3;

/** The fresh-runner range the landing page also shows, with where it was measured. */
const FRESH_RUNNER_FIGURE: GlanceFigure = {
  value: speedupRange(),
  text:
    `faster \`xcodebuild build\` on a fresh CI runner, measured on ${BENCHMARKS.length} ` +
    "public apps ([how](/#benchmarks))",
};

const ACTION_STEP = `- uses: warmbuild/action@${ACTION_VERSION}`;
const INSTALL_COMMAND = `curl -fsSL ${SITE}/install.sh | sh`;

const SETUP_GLANCE: Glance = {
  steps: [
    {
      text:
        "[Sign in with GitHub](/auth/github/login?next=%2Fapp%2F) and install the Warmbuild " +
        "GitHub App. It never reads code.",
    },
    {
      text: "On CI, add one step before `xcodebuild` and give the job `id-token: write`.",
      code: { name: ".github/workflows/build.yml", code: ACTION_STEP },
    },
    {
      text: "Optional, on a Mac: install the CLI in the repository (one binary, no Node.js).",
      code: { name: "Terminal", code: INSTALL_COMMAND },
    },
  ],
  outcome:
    "Fresh CI runners, pull requests and your Macs reuse what the default branch compiled, " +
    "with `xcodebuild` unchanged. If the cache is unreachable, builds run as before.",
  figure: FRESH_RUNNER_FIGURE,
};

const CI_GLANCE: Glance = {
  steps: [
    {
      text: "Give the job (or the workflow) `id-token: write`: that is the sign-in, no secret.",
      code: { name: ".github/workflows/build.yml", code: "permissions:\n  id-token: write" },
    },
    {
      text:
        "Add the step after the checkout, before the first `xcodebuild`. It starts a cache " +
        "server and exports `XCODE_XCCONFIG_FILE`, so `xcodebuild` stays unchanged.",
      code: { name: ".github/workflows/build.yml", code: ACTION_STEP },
    },
    {
      text: "Merge it. Pushes to the default branch write to the cache; everything else reads.",
    },
  ],
  outcome:
    "Pull requests and fresh runners reuse what the default branch compiled. Each job's " +
    "summary shows its hits, misses and where its time went.",
  figure: FRESH_RUNNER_FIGURE,
};

const MAC_GLANCE: Glance = {
  steps: [
    {
      text: "In the repository, run the installer. It needs macOS; the CLI is one binary, no Node.js.",
      code: { name: "Terminal", code: INSTALL_COMMAND },
    },
    {
      text:
        "Open the GitHub link it prints and enter the code. It then starts the cache, also " +
        "after every reboot.",
    },
    {
      text: "Build in Xcode as before, then check the hits. `warmbuild doctor` explains a miss.",
      code: { name: "Terminal", code: "warmbuild status" },
    },
  ],
  outcome:
    "Local builds and every worktree of the repository read what CI compiled on the default " +
    "branch. Laptops only read.",
};

const AGENTS_GLANCE: Glance = {
  steps: [
    {
      text: "Install the skill, for Claude Code, Codex, Cursor and other agents.",
      code: { name: "Terminal", code: "npx skills add warmbuild/action" },
    },
    {
      text: "No shell (Claude on the web, cloud agents)? Add the read-only MCP server instead.",
      code: { name: "MCP server URL", code: MCP_URL },
    },
    {
      text:
        "Ask the agent to set up Warmbuild. It follows [these steps](#agent-setup) and hands " +
        "you the two that need a person.",
    },
  ],
  outcome:
    "Agents start and check the cache, run the tests a change reaches, and read the CI " +
    "report: slow and flaky tests, findings, why a target missed.",
};

const TEST_SELECTION_GLANCE: Glance = {
  steps: [
    {
      text: "Turn it on in the Action step.",
      code: { name: ".github/workflows/build.yml", code: "with:\n  select-tests: true" },
    },
    {
      text: "Pass the selection to `xcodebuild test`; empty means run everything.",
      code: { name: "Terminal", code: "xcodebuild test -scheme App $WARMBUILD_ONLY_TESTING" },
    },
  ],
  outcome:
    "Pull requests run only the tests their change can reach. Pushes to the default branch " +
    "still run everything, so a skipped failure shows up one push later.",
};

const TEST_CACHE_STEP = `- uses: warmbuild/action/test-cache@${ACTION_VERSION}
  id: tests
  with:
    derived-data: \${{ runner.temp }}/dd
    destination: id=\${{ env.UDID }}`;

const TEST_RESULTS_GLANCE: Glance = {
  steps: [
    { text: "Build the tests with `xcodebuild build-for-testing` into a known DerivedData." },
    {
      text: "Add the test-cache step right after it.",
      code: { name: ".github/workflows/build.yml", code: TEST_CACHE_STEP },
    },
    {
      text: "Run `test-without-building` with `$WARMBUILD_ONLY_TESTING`, unless `tests` is `none`.",
    },
  ],
  outcome:
    "Test targets whose built products passed before are skipped and reported with that " +
    "run's result. When every target passed before, the Simulator need not boot.",
};

const CI_REPORT_GLANCE: Glance = {
  steps: [
    { text: "Nothing to add: the Action writes the report after every job." },
    {
      text: "Shut the Simulator down after the tests, so reading the results stays fast.",
      code: { name: ".github/workflows/build.yml", code: "- run: xcrun simctl shutdown all" },
    },
    { text: "Read it in the job summary, or on the dashboard's CI report tab for the history." },
  ],
  outcome:
    "Where each job's minutes went, findings with what they would save, failed and flaky " +
    "tests checked against the default branch, and symbolicated crashes.",
};

const RELEASE_GLANCE: Glance = {
  steps: [
    {
      text: "Run the Action in the archive job, as in any other job.",
      code: { name: ".github/workflows/release.yml", code: ACTION_STEP },
    },
    {
      text:
        "Let a Release build write first: a [write rule](/docs/security/#rules) for the " +
        "archive's ref, or a Release build on the default branch.",
    },
    { text: "Check the hits and misses in the job summary of the next archives." },
  ],
  outcome:
    "The archive's compile tasks hit what an earlier Release build wrote; linking, signing, " +
    "asset catalogs and dSYMs still run. How much it saves is not measured yet.",
};

const SECURITY_GLANCE: Glance = {
  steps: [
    { text: "Give CI jobs `id-token: write`: they sign in with GitHub's short-lived token." },
    { text: "Optional: account admins choose which refs may write, on the Write rules tab." },
  ],
  outcome:
    "Compiler outputs and build metadata, never source or logs, kept per account: served for " +
    "7 days, deleted after 14. Pull requests and Macs only read.",
};

const TROUBLESHOOTING_GLANCE: Glance = {
  steps: [
    {
      text:
        "On CI, read the job summary: it counts hits and misses and says when the cache " +
        "was off.",
    },
    {
      text: "On a Mac, ask the CLI why the hit rate is low.",
      code: { name: "Terminal", code: "warmbuild doctor" },
    },
    { text: "To turn it off, remove the step on CI, or run `warmbuild stop` on a Mac." },
  ],
  outcome:
    "When the cache is unreachable or the account is not approved, builds run without it, as " +
    "before. Nothing fails.",
};

/** By docs page slug (docs-pages.ts); the overview at /docs/ is "". */
export const GLANCES: Readonly<Record<string, Glance>> = {
  "": SETUP_GLANCE,
  ci: CI_GLANCE,
  mac: MAC_GLANCE,
  agents: AGENTS_GLANCE,
  "test-selection": TEST_SELECTION_GLANCE,
  "test-results": TEST_RESULTS_GLANCE,
  "ci-report": CI_REPORT_GLANCE,
  "release-builds": RELEASE_GLANCE,
  security: SECURITY_GLANCE,
  troubleshooting: TROUBLESHOOTING_GLANCE,
};
