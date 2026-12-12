import type { Invite } from "@warmbuild/api";
import type { TenantRow } from "@warmbuild/backend/tenants";
import { Context, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { type StoreError, wrapStoreError } from "./store.ts";
import { teamAccessQueries } from "./team-access-queries.ts";
import { teamInviteQueries } from "./team-invite-queries.ts";
import { teamRosterQueries } from "./team-roster-queries.ts";

export interface LiveAccess {
  readonly tenantId: string;
  readonly tenant: string;
  readonly status: "pending" | "approved" | "revoked";
  readonly repository: string;
  readonly source: "github" | "invite";
  readonly expiresAt: number | null;
}

export interface TeamRows {
  readonly members: ReadonlyArray<{
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
    readonly role: "admin" | "member";
  }>;
  readonly access: ReadonlyArray<{
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
    readonly repository: string;
    readonly source: "github" | "invite";
    readonly expiresAt: number | null;
  }>;
  readonly tokens: ReadonlyArray<{
    readonly id: string;
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
    readonly lastUsedAt: number | null;
    readonly live: boolean;
  }>;
  readonly blocked: ReadonlyArray<{
    readonly userId: string;
    readonly login: string;
    readonly avatarUrl: string | null;
  }>;
}

export interface StaleAccess {
  readonly tenantId: string;
  readonly userId: string;
  readonly repository: string;
  readonly installationId: string | null;
}

export class TeamStore extends Context.Service<
  TeamStore,
  {
    readonly tenantByLogin: (login: string) => Effect.Effect<Option.Option<TenantRow>, StoreError>;
    readonly grantGithub: (
      tenantId: string,
      userId: string,
      repository: string,
    ) => Effect.Effect<void, StoreError>;
    readonly dropGithub: (
      tenantId: string,
      userId: string,
      repository: string,
    ) => Effect.Effect<void, StoreError>;
    readonly touchChecked: (
      tenantId: string,
      userId: string,
      repository: string,
    ) => Effect.Effect<void, StoreError>;
    readonly accessOf: (userId: string) => Effect.Effect<ReadonlyArray<LiveAccess>, StoreError>;
    readonly isBlocked: (tenantId: string, userId: string) => Effect.Effect<boolean, StoreError>;
    readonly team: (tenantId: string) => Effect.Effect<TeamRows, StoreError>;
    readonly block: (
      tenantId: string,
      userId: string,
      by: string,
    ) => Effect.Effect<boolean, StoreError>;
    readonly unblock: (tenantId: string, userId: string) => Effect.Effect<boolean, StoreError>;
    readonly invites: (tenantId: string) => Effect.Effect<ReadonlyArray<Invite>, StoreError>;
    readonly createInvite: (
      tenantId: string,
      userId: string,
      options: { readonly repository: string; readonly note: string; readonly expiresAt: number },
    ) => Effect.Effect<{ readonly code: string; readonly invite: Invite }, StoreError>;
    readonly revokeInvite: (
      tenantId: string,
      inviteId: string,
    ) => Effect.Effect<boolean, StoreError>;
    readonly redeem: (
      code: string,
      userId: string,
    ) => Effect.Effect<
      Option.Option<{
        readonly tenantId: string;
        readonly tenant: string;
        readonly repository: string;
        readonly expiresAt: number;
        readonly blocked: boolean;
      }>,
      StoreError
    >;
    readonly staleGithub: (
      before: number,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<StaleAccess>, StoreError>;
    readonly revokeIdleTokens: (
      tenantId: string,
      userId: string,
    ) => Effect.Effect<number, StoreError>;
  }
>()("warmbuild/TeamStore") {
  static readonly layer = Layer.effect(
    TeamStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return {
        ...teamAccessQueries(sql, wrapStoreError),
        ...teamRosterQueries(sql, wrapStoreError),
        ...teamInviteQueries(sql, wrapStoreError),
      };
    }),
  );
}
