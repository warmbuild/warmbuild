import type { Developer, Invite } from "@warmbuild/api";
import { answer, DAY, empty, NOW, REPO, setup } from "./preview-scenario.ts";
import { me } from "./preview-tenants.ts";

const developer = (
  userId: string,
  login: string,
  access: Developer["access"],
  overrides: Partial<Developer> = {},
): Developer => ({
  userId,
  login,
  avatarUrl: null,
  access,
  repositories: [],
  accessUntil: null,
  tokens: 1,
  lastUsedAt: NOW - 3600_000,
  builds: 0,
  lastBuildAt: null,
  hits: 0,
  misses: 0,
  revoked: false,
  ...overrides,
});

let developers: Array<Developer> = empty
  ? []
  : [
      developer("1", "mikitahimpel", "admin", {
        builds: 41,
        lastBuildAt: NOW - 12 * 60_000,
        hits: 38_120,
        misses: 1_402,
      }),
      developer("2", "nexishq", "github", {
        repositories: [REPO],
        builds: 17,
        lastBuildAt: NOW - 3 * 3600_000,
        hits: 14_002,
        misses: 3_550,
      }),
      developer("3", "contractor-with-a-very-long-github-login", "invite", {
        repositories: [REPO],
        accessUntil: NOW + 9 * DAY,
        builds: 2,
        lastBuildAt: NOW - 2 * DAY,
        hits: 210,
        misses: 1_890,
      }),
      developer("4", "former-teammate", "former", {
        tokens: 0,
        lastUsedAt: NOW - 20 * DAY,
        revoked: true,
      }),
    ];

let invites: Array<Invite> = empty
  ? []
  : [
      {
        id: "i1",
        repository: REPO,
        note: "Design contractor",
        createdBy: "mikitahimpel",
        createdAt: NOW - 5 * DAY,
        expiresAt: NOW + 9 * DAY,
        uses: 1,
        revoked: false,
      },
      {
        id: "i2",
        repository: "*",
        note: "",
        createdBy: "mikitahimpel",
        createdAt: NOW - 40 * DAY,
        expiresAt: NOW - 10 * DAY,
        uses: 3,
        revoked: false,
      },
    ];

const setDeveloperRevoked = (userId: string, revoked: boolean) => {
  developers = developers.map((d) => (d.userId === userId ? { ...d, revoked } : d));
};

type UserParams = { params: { userId: string } };
type NewInvite = { repository: string; note: string; expiresInDays: number };

export const teamRoutes = {
  team: () =>
    answer(() => ({
      statsAvailable: true,
      developers: setup ? developers.map((d) => ({ ...d, builds: 0 })) : developers,
    })),
  revokeDeveloper: ({ params }: UserParams) =>
    answer(() => setDeveloperRevoked(params.userId, true)),
  restoreDeveloper: ({ params }: UserParams) =>
    answer(() => setDeveloperRevoked(params.userId, false)),
  invites: () => answer(() => invites),
  createInvite: ({ payload }: { payload: NewInvite }) =>
    answer(() => {
      const invite = {
        id: `i${invites.length + 10}`,
        repository: payload.repository,
        note: payload.note,
        createdBy: me.user.login,
        createdAt: NOW,
        expiresAt: NOW + payload.expiresInDays * DAY,
        uses: 0,
        revoked: false,
      };
      invites = [invite, ...invites];
      return {
        url: `${window.location.origin}/app/#/invite/wbi_preview0123456789abcdefghijklmnopqrstuv`,
        invite,
      };
    }),
  revokeInvite: ({ params }: { params: { inviteId: string } }) =>
    answer(() => {
      invites = invites.map((i) => (i.id === params.inviteId ? { ...i, revoked: true } : i));
    }),
  redeemInvite: () =>
    answer(() => ({
      tenant: "acme-ios",
      repository: REPO,
      expiresAt: NOW + 14 * DAY,
      webUrl: window.location.origin,
    })),
};
