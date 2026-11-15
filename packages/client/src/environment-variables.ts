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

// Credentials: a token for CI outside GitHub Actions, and where `login` keeps its file.
export const warmbuildToken = optionalVariable("WARMBUILD_TOKEN");
export const credentialsFile = optionalVariable("WARMBUILD_CREDENTIALS");
export const xdgConfigHome = optionalVariable("XDG_CONFIG_HOME");
// `file` keeps the token in the credentials file instead of the Keychain.
export const secretStoreKind = optionalVariable("WARMBUILD_SECRET_STORE");
// A stand-in for /usr/bin/security, for tests.
export const securityBinary = optionalVariable("WARMBUILD_SECURITY_BIN");

// GitHub Actions: the job's OIDC token endpoint (with `id-token: write`) and the job itself.
export const oidcRequestUrl = optionalVariable("ACTIONS_ID_TOKEN_REQUEST_URL");
export const oidcRequestToken = optionalVariable("ACTIONS_ID_TOKEN_REQUEST_TOKEN");
export const inGitHubActions = flagVariable("GITHUB_ACTIONS", "true");
// Set at all in GitHub Actions, whatever the value: some outputs only check for presence.
export const githubActionsSet = optionalVariable("GITHUB_ACTIONS").pipe(
  Effect.map((value) => value !== undefined),
);
export const githubRepository = optionalVariable("GITHUB_REPOSITORY");
export const githubEventPath = optionalVariable("GITHUB_EVENT_PATH");
export const githubWorkspace = optionalVariable("GITHUB_WORKSPACE");

// launchd sets it to the job's label, so the daemon knows launchd restarts it.
export const launchdServiceName = optionalVariable("XPC_SERVICE_NAME");
export const searchPath = optionalVariable("PATH");
// The xcconfig xcodebuild reads in this shell, beside the project's own.
export const xcodeXcconfigFile = optionalVariable("XCODE_XCCONFIG_FILE");
export const home = optionalVariable("HOME");
