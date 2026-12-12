import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { McpUser } from "./env.ts";

// A failure the agent should read: the repository is unknown, not the user's, or has no reports.
export class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  message: Schema.String,
}) {}

export class CurrentUser extends Context.Service<CurrentUser, McpUser>()(
  "warmbuild/mcp/CurrentUser",
) {}

export interface AccessibleTenant {
  readonly id: string;
  readonly login: string;
  // null: the whole account (a member). Otherwise the repositories team access grants, lower case.
  readonly repositories: ReadonlyArray<string> | null;
}

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const unavailable = () =>
  new ToolError({ message: "Warmbuild could not read its database, try again" });

// Who reads what, as the read routes the CLI uses decide it: members of an account (memberships from
// their last GitHub sign-in) read all of it, the site admin reads every account, and a developer with
// team access (migrations/0005_team_access.sql: a GitHub collaborator or an invite, live, not
// revoked by an admin, on an approved account) reads those repositories. Everything here reads.
export class Access extends Context.Service<
  Access,
  {
    readonly tenants: (user: McpUser) => Effect.Effect<ReadonlyArray<AccessibleTenant>, ToolError>;
    // The tenant whose CI reports hold `owner/name`, if the user may read that repository.
    readonly tenantOf: (user: McpUser, repository: string) => Effect.Effect<string, ToolError>;
  }
>()("warmbuild/mcp/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const teamAccess = (userId: string) =>
        sql<{ tenant_id: string; login: string; repository: string }>`
          SELECT DISTINCT a.tenant_id, t.login, a.repository FROM repo_access a JOIN tenants t ON t.id = a.tenant_id
          WHERE a.user_id = ${userId} AND t.status = 'approved' AND a.revoked_at IS NULL
            AND (a.expires_at IS NULL OR a.expires_at > ${Date.now()})
            AND NOT EXISTS (SELECT 1 FROM access_blocks b WHERE b.tenant_id = a.tenant_id AND b.user_id = a.user_id)
          ORDER BY t.login, a.repository`;

      const tenants = (user: McpUser) =>
        Effect.gen(function* () {
          const members = yield* sql<{
            id: string;
            login: string;
          }>`SELECT t.id, t.login FROM tenants t JOIN memberships m ON m.tenant_id = t.id WHERE m.user_id = ${user.userId}
            AND (m.role = 'admin' OR NOT EXISTS (SELECT 1 FROM access_blocks b WHERE b.tenant_id = t.id AND b.user_id = m.user_id)) ORDER BY t.login`;
          const out = new Map<
            string,
            { id: string; login: string; repositories: Array<string> | null }
          >(members.map((m) => [m.id, { ...m, repositories: null }]));
          for (const a of yield* teamAccess(user.userId)) {
            const entry = out.get(a.tenant_id) ?? {
              id: a.tenant_id,
              login: a.login,
              repositories: [],
            };
            if (entry.repositories)
              entry.repositories =
                a.repository === "*" ? null : [...entry.repositories, a.repository];
            out.set(a.tenant_id, entry);
          }
          return [...out.values()];
        }).pipe(Effect.mapError(unavailable));

      return {
        tenants,
        tenantOf: (user, repository) =>
          Effect.gen(function* () {
            if (!REPOSITORY.test(repository))
              return yield* new ToolError({ message: `"${repository}" is not owner/name` });
            const lower = repository.toLowerCase();
            const owner = lower.slice(0, lower.indexOf("/"));
            if (user.isAdmin) {
              const rows = yield* sql<{
                id: string;
              }>`SELECT id FROM tenants WHERE lower(login) = ${owner}`.pipe(
                Effect.mapError(unavailable),
              );
              if (rows[0]) return rows[0].id;
            }
            const tenant = (yield* tenants(user)).find((t) => t.login.toLowerCase() === owner);
            if (tenant && (tenant.repositories === null || tenant.repositories.includes(lower)))
              return tenant.id;
            return yield* new ToolError({
              message: tenant
                ? `${user.login} has Warmbuild access to ${tenant.repositories!.join(", ")} on ${tenant.login}, not ${repository}`
                : `${user.login} has no Warmbuild access to ${owner}: install the Warmbuild GitHub App there, ask an admin of the account for an invite, or sign in to the dashboard again to refresh memberships`,
            });
          }),
      };
    }),
  );
}
