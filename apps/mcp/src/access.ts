import { Array, Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { McpUser } from "./user.ts";

export class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  message: Schema.String,
}) {}

export interface AccessibleTenant {
  readonly id: string;
  readonly login: string;
  // null: the whole account (a member). Otherwise the repositories team access grants, lower case.
  readonly repositories: ReadonlyArray<string> | null;
}

interface TeamGrant {
  readonly tenant_id: string;
  readonly login: string;
  readonly repository: string;
}

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ALL_REPOSITORIES = "*";

const unavailable = () =>
  new ToolError({ message: "Warmbuild could not read its database, try again" });

const parseOwner = (repository: string) =>
  Effect.gen(function* () {
    if (!REPOSITORY.test(repository)) {
      return yield* new ToolError({ message: `"${repository}" is not owner/name` });
    }
    const lower = repository.toLowerCase();
    const owner = lower.slice(0, lower.indexOf("/"));
    return { lower, owner };
  });

const teamTenant = (grants: Array.NonEmptyReadonlyArray<TeamGrant>): AccessibleTenant => {
  const first = Array.headNonEmpty(grants);
  const wholeAccount = grants.some((grant) => grant.repository === ALL_REPOSITORIES);
  return {
    id: first.tenant_id,
    login: first.login,
    repositories: wholeAccount ? null : grants.map((grant) => grant.repository),
  };
};

const teamTenantsOf = (grants: ReadonlyArray<TeamGrant>) => {
  const byTenant = Array.groupBy(grants, (grant) => grant.tenant_id);
  // groupBy's record would list numeric ids in numeric order; keep the query's order instead.
  const tenantIds = Array.dedupe(grants.map((grant) => grant.tenant_id));
  return tenantIds.map((tenantId) => teamTenant(byTenant[tenantId]!));
};

const mergeTenants = (
  members: ReadonlyArray<AccessibleTenant>,
  team: ReadonlyArray<AccessibleTenant>,
) => {
  const memberIds = new Set(members.map((member) => member.id));
  return [...members, ...team.filter((tenant) => !memberIds.has(tenant.id))];
};

const noAccessMessage = (user: McpUser, owner: string) =>
  `${user.login} has no Warmbuild access to ${owner}: install the Warmbuild GitHub App there, ` +
  "ask an admin of the account for an invite, or sign in to the dashboard again to refresh " +
  "memberships";

const otherRepositoriesMessage = (
  user: McpUser,
  tenant: AccessibleTenant,
  granted: ReadonlyArray<string>,
  repository: string,
) =>
  `${user.login} has Warmbuild access to ${granted.join(", ")} on ${tenant.login}, ` +
  `not ${repository}`;

export class Access extends Context.Service<
  Access,
  {
    readonly tenants: (user: McpUser) => Effect.Effect<ReadonlyArray<AccessibleTenant>, ToolError>;
    readonly tenantOf: (user: McpUser, repository: string) => Effect.Effect<string, ToolError>;
  }
>()("warmbuild/mcp/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const memberTenants = (userId: string) =>
        sql<{ id: string; login: string }>`
          SELECT t.id, t.login FROM tenants t JOIN memberships m ON m.tenant_id = t.id
          WHERE m.user_id = ${userId}
            AND (m.role = 'admin' OR NOT EXISTS (
              SELECT 1 FROM access_blocks b WHERE b.tenant_id = t.id AND b.user_id = m.user_id))
          ORDER BY t.login`.pipe(
          Effect.map((rows) => rows.map((row) => ({ ...row, repositories: null }))),
        );

      const teamAccess = (userId: string) => {
        const now = Date.now();
        return sql<TeamGrant>`
          SELECT DISTINCT a.tenant_id, t.login, a.repository
          FROM repo_access a JOIN tenants t ON t.id = a.tenant_id
          WHERE a.user_id = ${userId} AND t.status = 'approved' AND a.revoked_at IS NULL
            AND (a.expires_at IS NULL OR a.expires_at > ${now})
            AND NOT EXISTS (
              SELECT 1 FROM access_blocks b
              WHERE b.tenant_id = a.tenant_id AND b.user_id = a.user_id)
          ORDER BY t.login, a.repository`;
      };

      const tenants = (user: McpUser) =>
        Effect.gen(function* () {
          const members = yield* memberTenants(user.userId);
          const grants = yield* teamAccess(user.userId);
          return mergeTenants(members, teamTenantsOf(grants));
        }).pipe(Effect.mapError(unavailable));

      // The site admin reads any account, as on the dashboard.
      const adminTenantId = (user: McpUser, owner: string) =>
        Effect.gen(function* () {
          if (!user.isAdmin) return undefined;
          const rows = yield* sql<{ id: string }>`
            SELECT id FROM tenants WHERE lower(login) = ${owner}`;
          return rows[0]?.id;
        }).pipe(Effect.mapError(unavailable));

      const tenantOf = (user: McpUser, repository: string) =>
        Effect.gen(function* () {
          const { lower, owner } = yield* parseOwner(repository);
          const adminTenant = yield* adminTenantId(user, owner);
          if (adminTenant !== undefined) return adminTenant;
          const all = yield* tenants(user);
          const tenant = all.find((candidate) => candidate.login.toLowerCase() === owner);
          if (tenant === undefined) {
            return yield* new ToolError({ message: noAccessMessage(user, owner) });
          }
          const granted = tenant.repositories;
          if (granted === null || granted.includes(lower)) return tenant.id;
          const message = otherRepositoriesMessage(user, tenant, granted, repository);
          return yield* new ToolError({ message });
        });

      return { tenants, tenantOf };
    }),
  );
}
