import type { TenantRow } from "@warmbuild/backend/tenants";
import { Array, Effect, Option } from "effect";
import { GitHubApp } from "../github/github.ts";
import { type StaleAccess, TeamStore } from "./team-store.ts";

const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export const RECHECK_MS = 24 * 3_600_000;
const RECHECK_BATCH = 100;
// Bounds the GitHub calls one CLI login can cause.
const MAX_CHECKED_REPOSITORIES = 50;
// Each check makes two GitHub calls; this caps how many run at once.
const GITHUB_CONCURRENCY = 4;

interface GitHubUserRef {
  readonly id: string;
  readonly login: string;
}

type RecheckOutcome = "kept" | "dropped";

const wantedRepositories = (repositories: ReadonlyArray<string>) => {
  const named = repositories.filter((repository) => REPOSITORY.test(repository));
  const lowered = new Set(named.map((repository) => repository.toLowerCase()));
  return [...lowered].slice(0, MAX_CHECKED_REPOSITORIES);
};

const ownerOf = (repository: string) => repository.split("/")[0] ?? "";

const installedTenant = (repository: string) =>
  Effect.gen(function* () {
    const team = yield* TeamStore;
    const tenant = yield* team.tenantByLogin(ownerOf(repository));
    return Option.filter(tenant, (row) => Boolean(row.installation_id));
  });

const isCollaboratorOn = Effect.fnUntraced(function* (
  tenant: TenantRow,
  installationId: string,
  repository: string,
  login: string,
) {
  const app = yield* GitHubApp;
  const found = yield* app.repository(installationId, repository);
  if (found === undefined || found.ownerId !== tenant.id) return false;
  return yield* app.isCollaborator(installationId, repository, login);
});

const checkRepository = Effect.fnUntraced(function* (user: GitHubUserRef, repository: string) {
  const team = yield* TeamStore;
  const tenant = yield* installedTenant(repository);
  if (Option.isNone(tenant)) return;
  const row = tenant.value;
  const installationId = row.installation_id ?? "";
  const allowed = yield* isCollaboratorOn(row, installationId, repository, user.login);
  if (allowed) {
    yield* team.grantGithub(row.id, user.id, repository);
    return;
  }
  yield* team.dropGithub(row.id, user.id, repository);
});

// When GitHub does not answer, what was recorded stays until the next check.
export const checkRepositories = (user: GitHubUserRef, repositories: ReadonlyArray<string>) =>
  Effect.forEach(
    wantedRepositories(repositories),
    (repository) =>
      checkRepository(user, repository).pipe(Effect.catchTag("GitHubError", () => Effect.void)),
    { concurrency: GITHUB_CONCURRENCY, discard: true },
  );

const stillCollaborator = Effect.fnUntraced(function* (row: StaleAccess, installationId: string) {
  const app = yield* GitHubApp;
  const login = yield* app.loginOf(installationId, row.userId);
  if (login === undefined) return false;
  return yield* app.isCollaborator(installationId, row.repository, login);
});

const isStillAllowed = (row: StaleAccess) =>
  row.installationId ? stillCollaborator(row, row.installationId) : Effect.succeed(false);

const recheckRow = Effect.fnUntraced(function* (row: StaleAccess) {
  const team = yield* TeamStore;
  const allowed = yield* isStillAllowed(row);
  if (allowed) {
    yield* team.touchChecked(row.tenantId, row.userId, row.repository);
    return Option.some<RecheckOutcome>("kept");
  }
  // The repository itself may be gone from the installation: also a no.
  yield* team.dropGithub(row.tenantId, row.userId, row.repository);
  return Option.some<RecheckOutcome>("dropped");
});

const recheckOrSkip = (row: StaleAccess) =>
  recheckRow(row).pipe(Effect.catchTag("GitHubError", () => Effect.succeedNone));

const countOf = (outcomes: ReadonlyArray<RecheckOutcome>, outcome: RecheckOutcome) =>
  Array.filter(outcomes, (each) => each === outcome).length;

export const recheckAccess = Effect.fn("recheckAccess")(function* (now: number = Date.now()) {
  const team = yield* TeamStore;
  const stale = yield* team.staleGithub(now - RECHECK_MS, RECHECK_BATCH);
  const results = yield* Effect.forEach(stale, recheckOrSkip, {
    concurrency: GITHUB_CONCURRENCY,
  });
  const outcomes = Array.getSomes(results);
  return {
    checked: stale.length,
    kept: countOf(outcomes, "kept"),
    dropped: countOf(outcomes, "dropped"),
  };
});
