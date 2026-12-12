import { Effect } from "effect";
import { GitHubApp } from "./github.ts";
import { TeamStore } from "./team-store.ts";

const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
// GitHub access is confirmed again after a day; the cron trigger runs every 15 minutes and checks
// up to this many rows per run.
export const RECHECK_MS = 24 * 3_600_000;
const RECHECK_BATCH = 100;

// At `warmbuild login`: for each repository the Mac builds, ask GitHub (as the account's App
// installation) whether the user is a collaborator, and record or drop the access. A repository
// of an account that has not installed the App, or one the installation cannot see, grants
// nothing. When GitHub does not answer, what was recorded stays until the next check.
export const checkRepositories = (
  user: { readonly id: string; readonly login: string },
  repositories: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const team = yield* TeamStore;
    const app = yield* GitHubApp;
    const wanted = [
      ...new Set(repositories.filter((r) => REPOSITORY.test(r)).map((r) => r.toLowerCase())),
    ].slice(0, 50);
    yield* Effect.forEach(
      wanted,
      (repository) =>
        Effect.gen(function* () {
          const tenant = yield* team.tenantByLogin(repository.split("/")[0]!);
          if (tenant._tag === "None" || !tenant.value.installation_id) return;
          const t = tenant.value;
          const repo = yield* app.repository(t.installation_id!, repository);
          const allowed =
            repo !== undefined &&
            repo.ownerId === t.id &&
            (yield* app.isCollaborator(t.installation_id!, repository, user.login));
          if (allowed) yield* team.grantGithub(t.id, user.id, repository);
          else yield* team.dropGithub(t.id, user.id, repository);
        }).pipe(Effect.catchTag("GitHubError", () => Effect.void)),
      { concurrency: 4 },
    );
  });

// The cron trigger: GitHub access older than a day is checked again, so a collaborator removed on
// GitHub loses the cache within a day (their tokens stop at the next session, at most 2 hours on).
export const recheckAccess = (now = Date.now()) =>
  Effect.gen(function* () {
    const team = yield* TeamStore;
    const app = yield* GitHubApp;
    const stale = yield* team.staleGithub(now - RECHECK_MS, RECHECK_BATCH);
    let kept = 0;
    let dropped = 0;
    yield* Effect.forEach(
      stale,
      (row) =>
        Effect.gen(function* () {
          if (!row.installationId) {
            dropped++;
            return yield* team.dropGithub(row.tenantId, row.userId, row.repository);
          }
          const login = yield* app.loginOf(row.installationId, row.userId);
          const allowed =
            login !== undefined &&
            (yield* app.isCollaborator(row.installationId, row.repository, login));
          if (allowed) {
            kept++;
            return yield* team.touchChecked(row.tenantId, row.userId, row.repository);
          }
          // The repository itself may be gone from the installation: also a no.
          dropped++;
          yield* team.dropGithub(row.tenantId, row.userId, row.repository);
        }).pipe(Effect.catchTag("GitHubError", () => Effect.void)),
      { concurrency: 4 },
    );
    return { checked: stale.length, kept, dropped };
  });
