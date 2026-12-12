import type { InviteLink } from "@warmbuild/api";
import { answer, DAY, empty, NOW, type TenantParams } from "./preview-scenario.ts";
import { adminTenants, me, tenant } from "./preview-tenants.ts";

export let inviteLinks: Array<InviteLink> = empty
  ? []
  : [
      {
        id: "inl_1",
        code: "iosdevweekly",
        url: "https://warmbuild.example/r/iosdevweekly",
        label: "iOS Dev Weekly, issue 712",
        creditCents: 10_000,
        maxRedemptions: 30,
        redemptions: 18,
        createdBy: "1",
        createdAt: NOW - 20 * DAY,
        expiresAt: null,
        disabledAt: null,
        status: "active",
      },
      {
        id: "inl_2",
        code: "jane-acme",
        url: "https://warmbuild.example/r/jane-acme",
        label: "jane",
        creditCents: 0,
        maxRedemptions: 5,
        redemptions: 5,
        createdBy: "1",
        createdAt: NOW - 9 * DAY,
        expiresAt: null,
        disabledAt: null,
        status: "exhausted",
      },
      {
        id: "inl_3",
        code: "h4ckm2qz",
        url: "https://warmbuild.example/r/h4ckm2qz",
        label: "twitter",
        creditCents: 5_000,
        maxRedemptions: 30,
        redemptions: 2,
        createdBy: "1",
        createdAt: NOW - 70 * DAY,
        expiresAt: NOW - 10 * DAY,
        disabledAt: null,
        status: "expired",
      },
    ];

const credits = () =>
  empty
    ? { balanceCents: 0, entries: [] }
    : {
        balanceCents: 10_000,
        entries: [
          {
            id: 1,
            amountCents: 10_000,
            reason: "invite",
            inviteCode: "iosdevweekly",
            note: "",
            createdAt: NOW - 12 * DAY,
            expiresAt: null,
          },
        ],
      };

export const creditRoutes = {
  credits: () => answer(credits),
  redeemInviteLink: ({ params }: TenantParams) =>
    answer(() => ({
      code: "iosdevweekly",
      creditCents: 10_000,
      tenant: {
        ...tenant(params.tenantId),
        status: "approved" as const,
        inviteCode: "iosdevweekly",
      },
    })),
};

type NewInviteLink = {
  code: string;
  label: string;
  creditCents: number;
  maxRedemptions: number;
  expiresInDays: number | null;
};

type LinkActivity = { params: { linkId: string }; payload: { active: boolean } };

const createInviteLink = (payload: NewInviteLink): InviteLink => {
  const code = payload.code || "k7pq3xwm";
  const link: InviteLink = {
    id: `inl_${inviteLinks.length + 10}`,
    code,
    url: `${window.location.origin}/r/${code}`,
    label: payload.label,
    creditCents: payload.creditCents,
    maxRedemptions: payload.maxRedemptions,
    redemptions: 0,
    createdBy: me.user.id,
    createdAt: NOW,
    expiresAt: payload.expiresInDays ? NOW + payload.expiresInDays * DAY : null,
    disabledAt: null,
    status: "active",
  };
  inviteLinks = [link, ...inviteLinks];
  return link;
};

const setInviteLinkActive = ({ params, payload }: LinkActivity) => {
  inviteLinks = inviteLinks.map((link) =>
    link.id === params.linkId
      ? {
          ...link,
          disabledAt: payload.active ? null : NOW,
          status: payload.active ? "active" : "disabled",
        }
      : link,
  );
  return inviteLinks.find((link) => link.id === params.linkId);
};

const inviteLinkRedemptions = () =>
  adminTenants.slice(0, 4).map((t, i) => ({
    tenantId: t.id,
    login: t.login,
    status: t.status,
    userId: String(100 + i),
    userLogin: `dev-${i}`,
    creditCents: 10_000,
    createdAt: NOW - i * DAY,
  }));

export const inviteLinkRoutes = {
  inviteLinks: () => answer(() => inviteLinks),
  createInviteLink: ({ payload }: { payload: NewInviteLink }) =>
    answer(() => createInviteLink(payload)),
  setInviteLinkActive: (request: LinkActivity) => answer(() => setInviteLinkActive(request)),
  inviteLinkRedemptions: () => answer(inviteLinkRedemptions),
};
