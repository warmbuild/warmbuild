import { Config, Effect, Option } from "effect";

const optionalVariable = (name: string): Effect.Effect<string | undefined> =>
  Config.String(name).pipe(Config.option, Effect.map(Option.getOrUndefined), Effect.orDie);

const flagVariable = (name: string, expected: string): Effect.Effect<boolean> =>
  optionalVariable(name).pipe(Effect.map((value) => value === expected));

export const warmbuildHome = optionalVariable("WARMBUILD_HOME");
export const warmbuildUrl = optionalVariable("WARMBUILD_URL");
export const warmbuildWeb = optionalVariable("WARMBUILD_WEB");
export const releasesUrl = optionalVariable("WARMBUILD_RELEASES_URL");

export const localTierMaxSize = optionalVariable("WARMBUILD_MAX_SIZE");

export const warmbuildToken = optionalVariable("WARMBUILD_TOKEN");
export const credentialsFile = optionalVariable("WARMBUILD_CREDENTIALS");
export const xdgConfigHome = optionalVariable("XDG_CONFIG_HOME");
export const secretStoreKind = optionalVariable("WARMBUILD_SECRET_STORE");
export const securityBinary = optionalVariable("WARMBUILD_SECURITY_BIN");

export const buildName = optionalVariable("WARMBUILD_BUILD");
export const preloadKeysFile = optionalVariable("WARMBUILD_PRELOAD_KEYS");

export const oidcRequestUrl = optionalVariable("ACTIONS_ID_TOKEN_REQUEST_URL");
export const oidcRequestToken = optionalVariable("ACTIONS_ID_TOKEN_REQUEST_TOKEN");
export const inGitHubActions = flagVariable("GITHUB_ACTIONS", "true");
export const githubActionsSet = optionalVariable("GITHUB_ACTIONS").pipe(
  Effect.map((value) => value !== undefined),
);
export const githubRepository = optionalVariable("GITHUB_REPOSITORY");
export const githubServerUrl = optionalVariable("GITHUB_SERVER_URL");
export const githubEventPath = optionalVariable("GITHUB_EVENT_PATH");
export const githubWorkspace = optionalVariable("GITHUB_WORKSPACE");
export const githubWorkflow = optionalVariable("GITHUB_WORKFLOW");
export const githubJob = optionalVariable("GITHUB_JOB");
export const githubRunId = optionalVariable("GITHUB_RUN_ID");
export const githubRunAttempt = optionalVariable("GITHUB_RUN_ATTEMPT");
export const githubSha = optionalVariable("GITHUB_SHA");
export const githubRef = optionalVariable("GITHUB_REF");
export const githubBaseRef = optionalVariable("GITHUB_BASE_REF");
export const githubEventName = optionalVariable("GITHUB_EVENT_NAME");
export const runnerEnvironment = optionalVariable("RUNNER_ENVIRONMENT");
export const runnerOs = optionalVariable("RUNNER_OS");
export const runnerArch = optionalVariable("RUNNER_ARCH");
export const runnerTemp = optionalVariable("RUNNER_TEMP");
export const imageVersion = optionalVariable("ImageVersion");
export const imageOs = optionalVariable("ImageOS");

export const selectionFile = optionalVariable("WARMBUILD_SELECTION");
export const testCachePlanFile = optionalVariable("WARMBUILD_TEST_CACHE");
export const stepCacheDirectory = optionalVariable("WARMBUILD_STEP_CACHE");
export const typecheckPlanFile = optionalVariable("WARMBUILD_TYPECHECK");

export const launchdServiceName = optionalVariable("XPC_SERVICE_NAME");
export const searchPath = optionalVariable("PATH");
export const xcodeXcconfigFile = optionalVariable("XCODE_XCCONFIG_FILE");
export const home = optionalVariable("HOME");
export const loginShell = optionalVariable("SHELL");
export const developerDir = optionalVariable("DEVELOPER_DIR");

export const noColor = optionalVariable("NO_COLOR");
export const continuousIntegration = optionalVariable("CI");
export const terminalType = optionalVariable("TERM");
export const colorTerm = optionalVariable("COLORTERM");
