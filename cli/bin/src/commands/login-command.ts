import { Array as Arr, Clock, Config, Console, Effect, Option, Terminal } from "effect";
import { Command, Flag } from "effect/cli";
import { readAccount } from "@warmbuild/auth/credentials";
import { login } from "@warmbuild/auth/login";
import { reportFailure } from "@warmbuild/core/process/command-failure";
import { EXIT_ERROR } from "@warmbuild/core/process/exit-codes";
import { setExitCode } from "@warmbuild/core/process/signals";
import { DEFAULT_WEB } from "@warmbuild/core/service-urls";
import { currentDevPaths } from "@warmbuild/dev/dev";
import { gitCheckout, readRepos } from "@warmbuild/dev/linked/repos";
import { githubRepository } from "@warmbuild/selection/git/git";
import { askTenant } from "./terminal-questions.ts";

const TOKEN_RENEWAL_MARGIN_MS = 7 * 86_400_000;

// Sent at login so a collaborator who is no member of the account gets read access to them.
const macRepositories = Effect.gen(function* () {
  const here = yield* gitCheckout(process.cwd());
  const linked = yield* readRepos(yield* currentDevPaths);
  const checkouts = [here, ...linked].filter((checkout) => checkout !== undefined);
  const repositories = yield* Effect.forEach(checkouts, githubRepository);
  return Arr.dedupe(repositories.filter((repository) => repository !== undefined));
});

const checkLogin = Effect.gen(function* () {
  const account = yield* readAccount();
  const now = yield* Clock.currentTimeMillis;
  const valid = account !== undefined && account.expiresAt > now + TOKEN_RENEWAL_MARGIN_MS;
  if (!valid) {
    yield* Console.log("Not signed in (or the token expires within a week).");
    return yield* setExitCode(EXIT_ERROR);
  }
  const until = new Date(account.expiresAt).toLocaleDateString();
  yield* Console.log(`Signed in to ${account.tenant} (token until ${until}).`);
});

const signIn = (flags: {
  readonly web: string;
  readonly tenant: Option.Option<string>;
  readonly write: boolean;
}) =>
  Effect.gen(function* () {
    const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
    const terminal = yield* Terminal.Terminal;
    const chooseTenant = (tenants: ReadonlyArray<string>) =>
      askTenant(tenants).pipe(Effect.provideService(Terminal.Terminal, terminal));
    yield* login({
      web: flags.web.replace(/\/$/, ""),
      tenant: Option.getOrUndefined(flags.tenant),
      write: flags.write,
      repositories: yield* macRepositories,
      ...(interactive ? { chooseTenant } : {}),
    });
  }).pipe(Effect.catch((error) => reportFailure(error.message)));

const loginFlags = {
  web: Flag.String("web").pipe(
    Flag.withDescription("Warmbuild web URL"),
    Flag.withFallbackConfig(Config.String("WARMBUILD_WEB")),
    Flag.withDefault(DEFAULT_WEB),
  ),
  tenant: Flag.String("tenant").pipe(
    Flag.withDescription("Account (GitHub user or organisation) when you belong to several"),
    Flag.optional,
  ),
  write: Flag.Boolean("write").pipe(
    Flag.withDefault(false),
    Flag.withDescription("A token that may also upload (account admins only)"),
  ),
  check: Flag.Boolean("check").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Only check: exit 0 when signed in with a token valid for another week, 1 otherwise " +
        "(install.sh signs in only then)",
    ),
  ),
};

export const loginCommand = Command.make("login", loginFlags, (flags) =>
  Effect.gen(function* () {
    if (flags.check) return yield* checkLogin;
    yield* signIn(flags);
  }),
).pipe(
  Command.withDescription(
    "Sign in with GitHub and keep a read-only API token in the macOS Keychain",
  ),
);
