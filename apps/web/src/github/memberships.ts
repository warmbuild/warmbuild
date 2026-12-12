import { Effect } from "effect";
import { GitHub, type GitHubInstallation } from "./github.ts";

const INSTALLATION_LOOKUPS = 4;

const membershipOf = (token: string, userId: string, installation: GitHubInstallation) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    // GitHub also lists an installation to collaborators on one of its repositories; they get
    // repository access (checkRepositories), not the whole account.
    if (installation.account.type === "User")
      return installation.account.id === userId ? [{ installation, role: "admin" as const }] : [];
    const role = yield* github.orgRole(token, installation.account.login);
    return role ? [{ installation, role }] : [];
  });

export const membershipsOf = (token: string) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const user = yield* github.user(token);
    const installations = yield* github.installations(token);
    return yield* Effect.forEach(
      installations,
      (installation) => membershipOf(token, user.id, installation),
      { concurrency: INSTALLATION_LOOKUPS },
    ).pipe(Effect.map((rows) => rows.flat()));
  });

export type Membership = Effect.Success<ReturnType<typeof membershipsOf>>[number];
