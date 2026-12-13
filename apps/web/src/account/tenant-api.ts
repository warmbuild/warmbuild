import { CurrentUser, Forbidden, Invalid, NotFound } from "@warmbuild/api";
import { Effect, Option } from "effect";
import { type AccountDeps, inviteOfRequest } from "./deps.ts";
import { requireTenantAdmin, storeDown, tenantFor } from "../api-access.ts";
import { InviteLinks, redeemInviteLink } from "../invite-links/invite-links.ts";
import { ProductEvents } from "../product-events.ts";
import { Store, tenantView } from "../store/store.ts";

interface TenantParams {
  readonly params: { readonly tenantId: string };
}

const installUrlOf = (appSlug: string) => `https://github.com/apps/${appSlug}/installations/new`;

export const tenantHandlers = (deps: AccountDeps) => {
  const { config, store, links, events } = deps;

  const me = () =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const tenants = yield* store.tenantsOf(user.userId).pipe(Effect.catch(storeDown));
      const invite = yield* inviteOfRequest(deps);
      return {
        invite: invite ? { code: invite.code, creditCents: invite.credit_cents } : null,
        user: {
          id: user.userId,
          login: user.login,
          avatarUrl: `https://avatars.githubusercontent.com/u/${user.userId}?v=4`,
        },
        isAdmin: user.isAdmin,
        tenants,
        installUrl: Option.getOrNull(Option.map(config.githubAppSlug, installUrlOf)),
        cacheUrl: config.cacheUrl,
        actionRef: config.actionRef,
      };
    });

  const tenantOf = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      const access = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return tenantView(access.tenant);
    });

  const credits = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return yield* links.credits(params.tenantId).pipe(Effect.catch(storeDown));
    });

  const redeemLink = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { role, tenant } = yield* tenantFor(store, user, params.tenantId);
      yield* requireTenantAdmin(role, "redeem an invite link");
      const link = yield* inviteOfRequest(deps);
      if (!link)
        return yield* new NotFound({
          message: "no invite link to redeem: open the link again",
        });
      const result = yield* redeemInviteLink(tenant.id, link.id, user.userId).pipe(
        Effect.provideService(InviteLinks, links),
        Effect.provideService(Store, store),
        Effect.provideService(ProductEvents, events),
        Effect.catch(storeDown),
      );
      if (result._tag === "AlreadyRedeemed")
        return yield* new Invalid({
          message: `${tenant.login} already redeemed an invite link`,
        });
      if (result._tag === "Revoked")
        return yield* new Forbidden({ message: `${tenant.login}'s access is revoked` });
      if (result._tag === "Unavailable")
        return yield* new NotFound({
          message: "this invite link expired, was used up or was disabled",
        });
      const updated = yield* store.tenant(tenant.id).pipe(Effect.catch(storeDown));
      return {
        code: result.code,
        creditCents: result.creditCents,
        tenant: tenantView(Option.getOrElse(updated, () => tenant)),
      };
    });

  return { me, tenantOf, credits, redeemLink };
};
