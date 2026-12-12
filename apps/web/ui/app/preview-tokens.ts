import type { ApiToken, WriteRule } from "@warmbuild/api";
import { answer, DAY, empty, NOW, type TenantParams } from "./preview-scenario.ts";
import { me } from "./preview-tenants.ts";

let tokens: Array<ApiToken> = empty
  ? []
  : [
      {
        id: "k1",
        name: "CI runner (mac mini, office rack 2)",
        canWrite: true,
        createdBy: "mikitahimpel",
        createdAt: NOW - 40 * DAY,
        expiresAt: NOW + 50 * DAY,
        lastUsedAt: NOW - 2 * 3600_000,
      },
      {
        id: "k2",
        name: "my laptop",
        canWrite: false,
        createdBy: "jordan-lee",
        createdAt: NOW - 12 * DAY,
        expiresAt: null,
        lastUsedAt: NOW - 3 * DAY,
      },
      {
        id: "k3",
        name: "an extremely long token name that someone typed to describe exactly which machine it is for",
        canWrite: false,
        createdBy: "a-very-long-github-login-name",
        createdAt: NOW - 3 * DAY,
        expiresAt: NOW + 27 * DAY,
        lastUsedAt: null,
      },
    ];

let rules: Array<WriteRule> = empty
  ? []
  : [
      { repository: "*", ref: "@default" },
      { repository: "acme-ios/app", ref: "refs/heads/release/*" },
    ];

type NewToken = { name: string; canWrite: boolean; expiresInDays: number | null };

export const tokenRoutes = {
  tokens: () => answer(() => tokens),
  createToken: ({ payload }: TenantParams & { payload: NewToken }) =>
    answer(() => {
      const apiToken = {
        id: `k${tokens.length + 10}`,
        name: payload.name,
        canWrite: payload.canWrite,
        createdBy: me.user.login,
        createdAt: NOW,
        expiresAt: payload.expiresInDays ? NOW + payload.expiresInDays * DAY : null,
        lastUsedAt: null,
      };
      tokens = [apiToken, ...tokens];
      return {
        token: "wb_live_preview_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJ",
        apiToken,
      };
    }),
  revokeToken: ({ params }: TenantParams) =>
    answer(() => {
      tokens = tokens.filter((token) => token.id !== params.tokenId);
    }),
  rules: () => answer(() => ({ rules })),
  setRules: ({ payload }: TenantParams & { payload: { rules: Array<WriteRule> } }) =>
    answer(() => {
      rules = [...payload.rules];
      return { rules };
    }),
};
