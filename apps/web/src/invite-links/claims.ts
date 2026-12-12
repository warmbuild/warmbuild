import { Effect, Option } from "effect";
import { AUTO_REDEEM_SLACK_MS, InviteLinks, linkStatus, redeemInviteLink } from "./invite-links.ts";
import { Store } from "../store/store.ts";

interface AccountMembership {
  readonly installation: { readonly id: string; readonly account: { readonly id: string } };
  readonly role: "admin" | "member";
}

interface InviteVisit {
  readonly code: string;
  readonly visitedAt: number;
}

const redeemableTenant = (membership: AccountMembership) =>
  Effect.gen(function* () {
    const links = yield* InviteLinks;
    const store = yield* Store;
    if (membership.role !== "admin") return undefined;
    const tenant = yield* store.tenant(membership.installation.account.id);
    if (tenant._tag === "None" || tenant.value.status === "revoked") return undefined;
    const redemption = yield* links.redemptionOf(tenant.value.id);
    if (Option.isSome(redemption)) return undefined;
    return tenant.value;
  });

const eligibleTenants = (
  memberships: ReadonlyArray<AccountMembership>,
  invite: InviteVisit,
  installedId: string | null,
) =>
  Effect.gen(function* () {
    const eligible: Array<string> = [];
    for (const membership of memberships) {
      const tenant = yield* redeemableTenant(membership);
      if (!tenant) continue;
      if (installedId && membership.installation.id === installedId) return [tenant.id];
      if (tenant.created_at >= invite.visitedAt - AUTO_REDEEM_SLACK_MS) eligible.push(tenant.id);
    }
    return eligible;
  });

// Redeems right away only for the account just installed (the installation id /setup passed on),
// or else for the one account the user administers that was installed since the visit.
export const attachInvite = (
  userId: string,
  memberships: ReadonlyArray<AccountMembership>,
  invite: InviteVisit,
  installedId: string | null,
) =>
  Effect.gen(function* () {
    const links = yield* InviteLinks;
    const link = yield* links.byCode(invite.code);
    if (link._tag === "None" || linkStatus(link.value) !== "active") return false;
    yield* links.claim(userId, link.value.id, invite.visitedAt);
    const eligible = yield* eligibleTenants(memberships, invite, installedId);
    if (eligible.length !== 1) return false;
    const result = yield* redeemInviteLink(eligible[0]!, link.value.id, userId);
    return result._tag === "Redeemed";
  });

export const redeemClaim = (userId: string, tenantId: string) =>
  Effect.gen(function* () {
    const links = yield* InviteLinks;
    const store = yield* Store;
    const claim = yield* links.claimOf(userId);
    if (claim._tag === "None") return;
    const tenant = yield* store.tenant(tenantId);
    if (
      tenant._tag === "None" ||
      tenant.value.created_at < claim.value.visitedAt - AUTO_REDEEM_SLACK_MS
    )
      return;
    yield* redeemInviteLink(tenantId, claim.value.linkId, userId);
  });
