import { SESSION_COOKIE } from "@warmbuild/api";
import { expect } from "vitest";
import {
  accounts,
  type api,
  BASE,
  codes,
  fakeGitHub,
  type FakeAccount,
  makeApp,
  signWebhook,
  testEnv,
} from "../helpers.ts";

const zed: FakeAccount = {
  user: { id: "40", login: "zed", name: null, avatarUrl: null },
  installations: [],
};
const zedInstalled: FakeAccount = {
  ...zed,
  installations: [{ id: "4000", account: { id: "40", login: "zed", type: "User" } }],
};
const yan: FakeAccount = {
  user: { id: "41", login: "yan", name: null, avatarUrl: null },
  installations: [{ id: "4100", account: { id: "41", login: "yan", type: "User" } }],
};
const kim: FakeAccount = {
  user: { id: "42", login: "kim", name: null, avatarUrl: null },
  installations: [{ id: "4200", account: { id: "42", login: "kim", type: "User" } }],
};

export const app = makeApp({
  github: fakeGitHub(
    { ...accounts, gho_zed: zed, gho_zed2: zedInstalled, gho_yan: yan, gho_kim: kim },
    {
      ...codes,
      "code-zed": "gho_zed",
      "code-zed2": "gho_zed2",
      "code-yan": "gho_yan",
      "code-kim": "gho_kim",
    },
  ),
});

export const setCookies = (response: Response) =>
  new Map(
    response.headers.getSetCookie().map((header) => {
      const [pair] = header.split(";");
      const equals = pair!.indexOf("=");
      return [pair!.slice(0, equals), { value: pair!.slice(equals + 1), raw: header }] as const;
    }),
  );

export const signIn = async (
  code: string,
  options: { next?: string; cookie?: string | undefined } = {},
) => {
  const start = await app.fetch(
    new Request(
      `${BASE}/auth/github/login${options.next ? `?next=${encodeURIComponent(options.next)}` : ""}`,
    ),
  );
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const nonce = setCookies(start).get("wb_oauth")!.value;
  const callback = await app.fetch(
    new Request(`${BASE}/auth/github/callback?code=${code}&state=${encodeURIComponent(state)}`, {
      headers: { cookie: [`wb_oauth=${nonce}`, options.cookie].filter(Boolean).join("; ") },
    }),
  );
  expect(callback.status).toBe(302);
  return {
    response: callback,
    session: `${SESSION_COOKIE}=${setCookies(callback).get(SESSION_COOKIE)!.value}`,
  };
};

export const visit = async (code: string, cookie?: string) => {
  const response = await app.fetch(
    new Request(`${BASE}/r/${code}`, { headers: cookie ? { cookie } : {} }),
  );
  const invite = setCookies(response).get("wb_invite");
  return { response, cookie: invite ? `wb_invite=${invite.value}` : undefined, raw: invite?.raw };
};

export const webhook = async (payload: unknown) => {
  const body = JSON.stringify(payload);
  return app.fetch(
    new Request(`${BASE}/github/webhook`, {
      method: "POST",
      headers: {
        "x-github-event": "installation",
        "x-hub-signature-256": await signWebhook("test-webhook-secret", body),
      },
      body,
    }),
  );
};

export const tenantRow = (id: string) =>
  testEnv.DB.prepare("SELECT status, invite_code FROM tenants WHERE id = ?").bind(id).first();
export const balance = async (id: string) =>
  (await testEnv.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS c FROM credit_ledger WHERE tenant_id = ?",
  )
    .bind(id)
    .first<{ c: number }>())!.c;

export interface NewLink {
  code: string;
  label: string;
  creditCents: number;
  maxRedemptions: number;
  expiresInDays: number | null;
}

export const linkCreator = (asAdmin: ReturnType<typeof api>) => (body: Partial<NewLink>) =>
  asAdmin("POST", "/api/admin/invite-links", {
    code: "",
    label: "",
    creditCents: 0,
    maxRedemptions: 30,
    expiresInDays: null,
    ...body,
  });
