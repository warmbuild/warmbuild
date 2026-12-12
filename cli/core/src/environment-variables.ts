import { Config, Effect, Option } from "effect";

// Every environment variable the CLI reads, in one place. An empty value counts as unset.

const optionalVariable = (name: string): Effect.Effect<string | undefined> =>
  Config.String(name).pipe(Config.option, Effect.map(Option.getOrUndefined), Effect.orDie);

const flagVariable = (name: string, expected: string): Effect.Effect<boolean> =>
  optionalVariable(name).pipe(Effect.map((value) => value === expected));

// Where the CLI keeps its state on a developer's Mac (default ~/.warmbuild).
export const warmbuildHome = optionalVariable("WARMBUILD_HOME");
// The cache API and the dashboard, for other stages than production.
export const warmbuildUrl = optionalVariable("WARMBUILD_URL");
export const warmbuildWeb = optionalVariable("WARMBUILD_WEB");
// Where self-update looks for releases (tests point it at a local server).
export const releasesUrl = optionalVariable("WARMBUILD_RELEASES_URL");

// The local tier's size cap (20G, 512MiB, 10 GB) for servers started without --max-size.
export const localTierMaxSize = optionalVariable("WARMBUILD_MAX_SIZE");

// Credentials: a token for CI outside GitHub Actions, and where `login` keeps its file.
export const warmbuildToken = optionalVariable("WARMBUILD_TOKEN");
export const credentialsFile = optionalVariable("WARMBUILD_CREDENTIALS");
export const xdgConfigHome = optionalVariable("XDG_CONFIG_HOME");
// `file` keeps the token in the credentials file instead of the Keychain.
export const secretStoreKind = optionalVariable("WARMBUILD_SECRET_STORE");
// A stand-in for /usr/bin/security, for tests.
export const securityBinary = optionalVariable("WARMBUILD_SECURITY_BIN");

// The name of this build among the builds of one workflow (the Action's `build` input): a matrix
// runs several under one job name, and each preloads what its own last build used.
export const buildName = optionalVariable("WARMBUILD_BUILD");
// A file of hashed entry keys (hex, one per line) the server preloads when it starts, to measure
// how fast a runner fills its local tier.
export const preloadKeysFile = optionalVariable("WARMBUILD_PRELOAD_KEYS");

// GitHub Actions: the job's OIDC token endpoint (with `id-token: write`) and the job itself.
export const oidcRequestUrl = optionalVariable("ACTIONS_ID_TOKEN_REQUEST_URL");
export const oidcRequestToken = optionalVariable("ACTIONS_ID_TOKEN_REQUEST_TOKEN");
export const inGitHubActions = flagVariable("GITHUB_ACTIONS", "true");
// Set at all in GitHub Actions, whatever the value: some outputs only check for presence.
export const githubActionsSet = optionalVariable("GITHUB_ACTIONS").pipe(
  Effect.map((value) => value !== undefined),
);
export const githubRepository = optionalVariable("GITHUB_REPOSITORY");
// https://github.com, or a GitHub Enterprise Server's address, for links to runs.
export const githubServerUrl = optionalVariable("GITHUB_SERVER_URL");
export const githubEventPath = optionalVariable("GITHUB_EVENT_PATH");
export const githubWorkspace = optionalVariable("GITHUB_WORKSPACE");
// The job a CI report describes.
export const githubWorkflow = optionalVariable("GITHUB_WORKFLOW");
export const githubJob = optionalVariable("GITHUB_JOB");
export const githubRunId = optionalVariable("GITHUB_RUN_ID");
export const githubRunAttempt = optionalVariable("GITHUB_RUN_ATTEMPT");
export const githubSha = optionalVariable("GITHUB_SHA");
export const githubRef = optionalVariable("GITHUB_REF");
// A pull request's base branch, empty outside pull requests.
export const githubBaseRef = optionalVariable("GITHUB_BASE_REF");
export const githubEventName = optionalVariable("GITHUB_EVENT_NAME");
// The runner: where it runs, its OS and architecture, and the hosted image.
export const runnerEnvironment = optionalVariable("RUNNER_ENVIRONMENT");
export const runnerOs = optionalVariable("RUNNER_OS");
export const runnerArch = optionalVariable("RUNNER_ARCH");
export const runnerTemp = optionalVariable("RUNNER_TEMP");
export const imageVersion = optionalVariable("ImageVersion");
export const imageOs = optionalVariable("ImageOS");

// Files the Action's steps wrote for its post step: the test selection, the test-cache plan, the
// cached steps' plans and the type-check plan.
export const selectionFile = optionalVariable("WARMBUILD_SELECTION");
export const testCachePlanFile = optionalVariable("WARMBUILD_TEST_CACHE");
// The directory the step-cache step writes one plan per cached step into.
export const stepCacheDirectory = optionalVariable("WARMBUILD_STEP_CACHE");
export const typecheckPlanFile = optionalVariable("WARMBUILD_TYPECHECK");

// launchd sets it to the job's label, so the daemon knows launchd restarts it.
export const launchdServiceName = optionalVariable("XPC_SERVICE_NAME");
export const searchPath = optionalVariable("PATH");
// The xcconfig xcodebuild reads in this shell, beside the project's own.
export const xcodeXcconfigFile = optionalVariable("XCODE_XCCONFIG_FILE");
export const home = optionalVariable("HOME");
// The login shell, whose profile `start` offers to set XCODE_XCCONFIG_FILE in.
export const loginShell = optionalVariable("SHELL");
// The Xcode xcrun and xcodebuild use, instead of the one xcode-select chose.
export const developerDir = optionalVariable("DEVELOPER_DIR");

// How the CLI prints: plain text, without colour or animation, when NO_COLOR or CI is set or the
// terminal is dumb (terminal-output.ts); COLORTERM says whether it takes 24-bit colour.
export const noColor = optionalVariable("NO_COLOR");
export const continuousIntegration = optionalVariable("CI");
export const terminalType = optionalVariable("TERM");
export const colorTerm = optionalVariable("COLORTERM");
