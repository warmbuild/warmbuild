import { describe, expect, it } from "@effect/vitest";
import { TenantRow } from "@warmbuild/backend/tenants";
import { Effect, Layer, Option } from "effect";
import { GitHubApp } from "../../src/github/github.ts";
import { GitHubError } from "../../src/github/github-error.ts";
import { checkRepositories, recheckAccess } from "../../src/team/access.ts";
import { type StaleAccess, TeamStore } from "../../src/team/team-store.ts";

const NOW = 1_000_000_000_000;

const MONA = new TenantRow({
  id: "700",
  login: "mona",
  account_type: "User",
  installation_id: "7",
  status: "approved",
  regions: [],
  quota_storage_bytes: 0,
  quota_egress_bytes: 0,
  quota_ops: 0,
  over_quota: null,
  usage_storage_bytes: 0,
  usage_egress_bytes: 0,
  usage_ops: 0,
  usage_swept_at: null,
  created_at: NOW,
  updated_at: NOW,
});

const stale = (userId: string, installationId: string | null): StaleAccess => ({
  tenantId: MONA.id,
  userId,
  repository: "mona/app",
  installationId,
});

const record = (calls: Array<string>, entry: string) => Effect.sync(() => void calls.push(entry));

const teamStore = (rows: ReadonlyArray<StaleAccess>, calls: Array<string>) =>
  Layer.mock(TeamStore, {
    staleGithub: () => Effect.succeed(rows),
    touchChecked: (_tenantId, userId) => record(calls, `touch:${userId}`),
    dropGithub: (_tenantId, userId) => record(calls, `drop:${userId}`),
    grantGithub: (_tenantId, userId, repository) => record(calls, `grant:${userId}:${repository}`),
    tenantByLogin: (login) =>
      Effect.succeed(login === MONA.login ? Option.some(MONA) : Option.none()),
  });

const loginOf = (_installationId: string, userId: string) => {
  if (userId === "down") return Effect.fail(new GitHubError({ message: "down" }));
  if (userId === "gone") return Effect.succeed(undefined);
  return Effect.succeed(userId);
};

const gitHubApp = Layer.mock(GitHubApp, {
  loginOf,
  isCollaborator: (_installationId, _repository, login) => Effect.succeed(login === "carl"),
  repository: (_installationId, repository) =>
    Effect.succeed({
      fullName: repository,
      ownerId: MONA.id,
      private: true,
      defaultBranch: "main",
    }),
});

const fakes = (rows: ReadonlyArray<StaleAccess>, calls: Array<string>) =>
  Layer.merge(teamStore(rows, calls), gitHubApp);

describe("recheckAccess", () => {
  it.effect("counts what it kept and dropped, and skips rows GitHub did not answer for", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const rows = [
        stale("carl", "7"),
        stale("dave", "7"),
        stale("gone", "7"),
        stale("erin", null),
        stale("down", "7"),
      ];
      const result = yield* recheckAccess(NOW).pipe(Effect.provide(fakes(rows, calls)));
      expect(result).toEqual({ checked: 5, kept: 1, dropped: 3 });
      expect(calls.toSorted()).toEqual(["drop:dave", "drop:erin", "drop:gone", "touch:carl"]);
    }),
  );
});

describe("checkRepositories", () => {
  it.effect("checks each named repository once, lower-cased, and skips unknown owners", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const user = { id: "701", login: "carl" };
      const named = ["mona/App", "mona/app", "someone/else", "not a repo"];
      yield* checkRepositories(user, named).pipe(Effect.provide(fakes([], calls)));
      expect(calls).toEqual(["grant:701:mona/app"]);
    }),
  );
});
