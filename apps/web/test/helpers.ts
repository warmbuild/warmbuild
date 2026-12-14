import { CSRF_HEADER, SESSION_COOKIE } from "@warmbuild/api";
import { env } from "cloudflare:workers";
import { ConfigProvider, Effect, Layer, ManagedRuntime } from "effect";
import { type AppOverrides, makeAppLayer, WebHandler } from "../src/app.ts";
import { bindingsLayer, type WebBindings } from "../src/bindings.ts";
import { GitHub, type GitHubInstallation, type GitHubUser } from "../src/github/github.ts";
import { GitHubError } from "../src/github/github-error.ts";
import { sweep } from "../src/sweep.ts";
import { UsageStats } from "../src/usage-stats.ts";

export const testEnv = env;
export const BASE = "https://web.test";
export const OTHER_APP_TOKEN_PREFIX = "ghu_other_";

export interface FakeAccount {
  readonly user: GitHubUser;
  readonly installations: ReadonlyArray<GitHubInstallation>;
  readonly orgRoles?: Record<string, "admin" | "member">;
}

export const fakeGitHub = (
  accounts: Record<string, FakeAccount>,
  codes: Record<string, string> = {},
) =>
  Layer.succeed(GitHub, {
    exchangeCode: (code) =>
      codes[code]
        ? Effect.succeed(codes[code])
        : Effect.fail(new GitHubError({ message: "bad code" })),
    user: (token) =>
      accounts[token]
        ? Effect.succeed(accounts[token].user)
        : Effect.fail(new GitHubError({ message: "401" })),
    installations: (token) => Effect.succeed(accounts[token]?.installations ?? []),
    orgRole: (token, org) => Effect.succeed(accounts[token]?.orgRoles?.[org]),
    ownsToken: (token) => Effect.succeed(!token.startsWith(OTHER_APP_TOKEN_PREFIX)),
  });

export const admin: FakeAccount = {
  user: { id: "1", login: "boss", name: "Boss", avatarUrl: null },
  installations: [],
};
export const acme = (id = "500"): GitHubInstallation => ({
  id: `inst-${id}`,
  account: { id, login: `acme${id}`, type: "Organization" },
});
export const alice: FakeAccount = {
  user: { id: "10", login: "alice", name: "Alice", avatarUrl: null },
  installations: [
    acme("500"),
    { id: "inst-10", account: { id: "10", login: "alice", type: "User" } },
  ],
  orgRoles: { acme500: "admin" },
};
export const bob: FakeAccount = {
  user: { id: "11", login: "bob", name: null, avatarUrl: null },
  installations: [acme("500")],
  orgRoles: { acme500: "member" },
};
export const eve: FakeAccount = {
  user: { id: "12", login: "eve", name: null, avatarUrl: null },
  installations: [acme("600")],
  orgRoles: { acme600: "admin" },
};

export const accounts = { gho_admin: admin, gho_alice: alice, gho_bob: bob, gho_eve: eve };
export const codes = {
  "code-admin": "gho_admin",
  "code-alice": "gho_alice",
  "code-bob": "gho_bob",
  "code-eve": "gho_eve",
};

export interface TestAppOptions extends AppOverrides {
  readonly bindings?: Partial<WebBindings>;
}

// The Worker's own wiring, configured by the Miniflare bindings in vitest.config.ts.
export const makeApp = ({ bindings = {}, ...overrides }: TestAppOptions = {}) => {
  const runtime = ManagedRuntime.make(
    makeAppLayer(overrides).pipe(
      Layer.provide(bindingsLayer({ ...env, ...bindings })),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
    ),
  );
  const handler = runtime.runPromise(Effect.service(WebHandler));
  return {
    fetch: (request: Request) => handler.then((handle) => handle(request)),
    sweep: () => runtime.runPromise(sweep),
    dispose: () => runtime.dispose(),
  };
};

export const makeTestApp = () =>
  makeApp({
    github: fakeGitHub(accounts, codes),
    stats: UsageStats.fixed({
      available: true,
      days: [
        {
          day: "2026-11-10",
          builds: 2,
          hits: 10,
          misses: 2,
          bytesDown: 5,
          bytesUp: 1,
          durationMs: 1000,
        },
      ],
      timeSavedMs: 2000,
    }),
  });

export type App = ReturnType<typeof makeTestApp>;

const cookieValue = (response: Response, name: string) => {
  for (const c of response.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const [k, v] = pair!.split("=");
    if (k === name) return v;
  }
  return undefined;
};

export const signIn = async (app: App, code: string) => {
  const start = await app.fetch(new Request(`${BASE}/auth/github/login`));
  const location = new URL(start.headers.get("location")!);
  const state = location.searchParams.get("state")!;
  const nonce = cookieValue(start, "wb_oauth")!;
  const callback = await app.fetch(
    new Request(`${BASE}/auth/github/callback?code=${code}&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `wb_oauth=${nonce}` },
    }),
  );
  if (callback.status !== 302)
    throw new Error(`callback ${callback.status}: ${await callback.text()}`);
  return `${SESSION_COOKIE}=${cookieValue(callback, SESSION_COOKIE)}`;
};

export const api =
  (app: App, cookie: string | undefined) =>
  async (method: string, path: string, body?: unknown, csrf = true) => {
    const headers: Record<string, string> = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (csrf) headers[CSRF_HEADER] = "1";
    const response = await app.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };

export const signWebhook = async (secret: string, body: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return `sha256=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
};
