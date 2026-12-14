import { CurrentUser, Forbidden, Invalid, type NewInvite, NotFound } from "@warmbuild/api";
import { Effect, Option } from "effect";
import type { AccountDeps } from "./deps.ts";
import { requireTenantAdmin, storeDown, tenantFor } from "../api-access.ts";
import { DAY_MS } from "../sessions.ts";
import { teamView } from "./team-view.ts";

const TEAM_STATS_DAYS = 30;

interface TenantParams {
  readonly params: { readonly tenantId: string };
}
interface DeveloperParams {
  readonly params: { readonly tenantId: string; readonly userId: string };
}

const INVITE_REPOSITORY = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const EVERY_REPOSITORY = "*";

const invalidInviteRepository = (repository: string, login: string) => {
  const [owner] = repository.split("/");
  if (repository === EVERY_REPOSITORY) return false;
  return !INVITE_REPOSITORY.test(repository) || owner !== login.toLowerCase();
};

export const teamHandlers = (deps: AccountDeps) => {
  const { config, store, stats, team } = deps;

  const audit = (adminId: string, action: string, tenantId: string, detail: unknown) =>
    store.audit({ adminId, action, tenantId, detail }).pipe(Effect.catch(storeDown));

  const teamOf = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      const rows = yield* team.team(params.tenantId).pipe(Effect.catch(storeDown));
      const subjects = yield* stats.bySubject(params.tenantId, TEAM_STATS_DAYS);
      return {
        statsAvailable: subjects !== undefined,
        developers: teamView(rows, subjects ?? []),
      };
    });

  const revokeDeveloper = ({ params }: DeveloperParams) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { role } = yield* tenantFor(store, user, params.tenantId);
      yield* requireTenantAdmin(role, "revoke developers");
      if (params.userId === user.userId)
        return yield* new Forbidden({ message: "you cannot revoke yourself" });
      const target = yield* store
        .access({ userId: params.userId, isAdmin: false }, params.tenantId)
        .pipe(Effect.catch(storeDown));
      if (Option.isSome(target) && target.value.role === "admin")
        return yield* new Forbidden({
          message: "an admin of the account cannot be revoked here; change their role on GitHub",
        });
      const done = yield* team
        .block(params.tenantId, params.userId, user.userId)
        .pipe(Effect.catch(storeDown));
      if (!done) return yield* new NotFound({ message: "no such developer" });
      yield* audit(user.userId, "team:revoke", params.tenantId, { userId: params.userId });
    });

  const restoreDeveloper = ({ params }: DeveloperParams) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { role } = yield* tenantFor(store, user, params.tenantId);
      yield* requireTenantAdmin(role, "restore developers");
      const done = yield* team
        .unblock(params.tenantId, params.userId)
        .pipe(Effect.catch(storeDown));
      if (!done) return yield* new NotFound({ message: "that developer is not revoked" });
      yield* audit(user.userId, "team:restore", params.tenantId, { userId: params.userId });
    });

  const invites = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return yield* team.invites(params.tenantId).pipe(Effect.catch(storeDown));
    });

  const createInvite = ({
    params,
    payload,
  }: TenantParams & { readonly payload: typeof NewInvite.Type }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { role, tenant } = yield* tenantFor(store, user, params.tenantId);
      yield* requireTenantAdmin(role, "create invite links");
      const repository = payload.repository.trim().toLowerCase();
      if (invalidInviteRepository(repository, tenant.login)) {
        return yield* new Invalid({
          message:
            `name one of ${tenant.login}'s repositories as ${tenant.login}/name, ` +
            "or * for all of them",
        });
      }
      const created = yield* team
        .createInvite(params.tenantId, user.userId, {
          repository,
          note: payload.note.trim(),
          expiresAt: Date.now() + payload.expiresInDays * DAY_MS,
        })
        .pipe(Effect.catch(storeDown));
      yield* audit(user.userId, "invite:create", params.tenantId, {
        id: created.invite.id,
        repository,
      });
      // The code travels in the fragment, so it never reaches a server log.
      return { url: `${config.publicUrl}/app/#/invite/${created.code}`, invite: created.invite };
    });

  const revokeInvite = ({
    params,
  }: {
    readonly params: { readonly tenantId: string; readonly inviteId: string };
  }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { role } = yield* tenantFor(store, user, params.tenantId);
      yield* requireTenantAdmin(role, "revoke invite links");
      const done = yield* team
        .revokeInvite(params.tenantId, params.inviteId)
        .pipe(Effect.catch(storeDown));
      if (!done) return yield* new NotFound({ message: "no such invite" });
      yield* audit(user.userId, "invite:revoke", params.tenantId, { id: params.inviteId });
    });

  const redeemInvite = ({ payload }: { readonly payload: { readonly code: string } }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const found = yield* team
        .redeem(payload.code.trim(), user.userId)
        .pipe(Effect.catch(storeDown));
      if (Option.isNone(found))
        return yield* new NotFound({
          message: "this invite link expired, was revoked or is not valid; ask for a new one",
        });
      if (found.value.blocked)
        return yield* new Forbidden({
          message: `an admin of ${found.value.tenant} revoked your access`,
        });
      return {
        tenant: found.value.tenant,
        repository: found.value.repository,
        expiresAt: found.value.expiresAt,
        webUrl: config.publicUrl,
      };
    });

  return {
    teamOf,
    revokeDeveloper,
    restoreDeveloper,
    invites,
    createInvite,
    revokeInvite,
    redeemInvite,
  };
};
