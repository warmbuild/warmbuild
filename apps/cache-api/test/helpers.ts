import { CacheApi, Protocol, type Session } from "@warmbuild/api";
import { base64url, sha256, sha256Hex } from "@warmbuild/backend/crypto";
import { env } from "cloudflare:workers";
import { ConfigProvider, Effect, Layer, ManagedRuntime } from "effect";
import { appLayer, makeFetch, type AppOverrides } from "../src/app.ts";
import { bindingsLayer } from "../src/bindings.ts";
import { DefaultBranch } from "../src/github.ts";
import { JwksSource, type Jwk } from "../src/session/oidc.ts";
import { Usage, type UsageEvent } from "../src/usage.ts";

export const testEnv = env;
export const ISSUER = "https://oidc.test";

const pair = (await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const publicJwk = {
  ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as Jwk),
  kid: "test-key",
};

export const fakeJwks = Layer.succeed(JwksSource, { fetch: Effect.succeed([publicJwk]) });

export const oidcToken = async (
  overrides: Record<string, unknown> = {},
  key: CryptoKey = pair.privateKey,
) => {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: ISSUER,
    aud: "warmbuild",
    exp: now + 300,
    nbf: now - 10,
    sub: "repo:acme/app:ref:refs/heads/main",
    repository: "acme/app",
    repository_owner: "acme",
    repository_owner_id: "1001",
    ref: "refs/heads/main",
    event_name: "push",
    run_id: "42",
    run_attempt: "1",
    ...overrides,
  };
  const header = base64url(JSON.stringify({ alg: "RS256", kid: "test-key", typ: "JWT" }));
  const payload = base64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64url(new Uint8Array(sig))}`;
};

export const otherKey = (
  (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair
).privateKey;

const testConfig = (values: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromUnknown({ ...testEnv, ...values }));

export const makeTestApp = (
  options: { config?: Record<string, string>; overrides?: AppOverrides } = {},
) => {
  const events: Array<UsageEvent> = [];
  const layer = appLayer({
    jwks: fakeJwks,
    issuer: ISSUER,
    usage: Usage.memory(events),
    defaultBranch: DefaultBranch.fixed(undefined),
    tenantTtlMillis: 0,
    ...options.overrides,
  }).pipe(Layer.provide(bindingsLayer(testEnv)), Layer.provide(testConfig(options.config ?? {})));
  const app = { fetch: makeFetch(ManagedRuntime.make(layer)) };
  return { app, events };
};

export type TestApp = ReturnType<typeof makeTestApp>["app"];

export const seedTenant = async (
  id: string,
  login: string,
  options: {
    status?: string;
    overQuota?: string | null;
    rules?: Array<{ repository: string; ref: string }>;
  } = {},
) => {
  const now = Date.now();
  await testEnv.DB.prepare(
    "INSERT OR REPLACE INTO tenants (id, login, account_type, status, " +
      "over_quota, created_at, updated_at) VALUES (?, ?, 'Organization', ?, " +
      "?, ?, ?)",
  )
    .bind(id, login, options.status ?? "approved", options.overQuota ?? null, now, now)
    .run();
  await testEnv.DB.prepare("DELETE FROM write_rules WHERE tenant_id = ?").bind(id).run();
  for (const rule of options.rules ?? []) {
    await testEnv.DB.prepare(
      "INSERT INTO write_rules (tenant_id, repository, ref, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(id, rule.repository, rule.ref, now)
      .run();
  }
};

export const seedToken = async (
  tenantId: string,
  token: string,
  options: { canWrite?: boolean; expiresAt?: number | null; revoked?: boolean } = {},
) => {
  const now = Date.now();
  await testEnv.DB.prepare(
    "INSERT OR IGNORE INTO users (id, login, created_at, last_login_at) " +
      "VALUES ('u1', 'alice', ?, ?)",
  )
    .bind(now, now)
    .run();
  await testEnv.DB.prepare(
    "INSERT INTO api_tokens (id, tenant_id, user_id, name, hash, can_write, " +
      "created_at, expires_at, revoked_at) VALUES (?, ?, 'u1', 'test', ?, ?, " +
      "?, ?, ?)",
  )
    .bind(
      crypto.randomUUID(),
      tenantId,
      await sha256Hex(token),
      options.canWrite ? 1 : 0,
      now,
      options.expiresAt ?? null,
      options.revoked ? now : null,
    )
    .run();
};

export const exchange = async (app: TestApp, body: unknown) => {
  const response = await app.fetch(
    new Request("http://cache/v1/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as Session & { _tag?: string } };
};

export const session = async (app: TestApp, claims: Record<string, unknown> = {}) => {
  const { status, body } = await exchange(app, { kind: "oidc", token: await oidcToken(claims) });
  if (status !== 200) throw new Error(`session ${status} ${JSON.stringify(body)}`);
  return body;
};

export const batch = async (app: TestApp, token: string, ops: ReadonlyArray<Protocol.BatchOp>) => {
  const response = await app.fetch(
    new Request("http://cache/v1/batch", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
      body: Protocol.encodeBatch(ops),
    }),
  );
  if (response.status !== 200)
    return {
      status: response.status,
      results: [] as Array<Protocol.BatchResult>,
      text: await response.text(),
    };
  return {
    status: 200,
    results: Protocol.decodeResults(new Uint8Array(await response.arrayBuffer())),
    text: "",
  };
};

export const object = async (blob: string, refs: ReadonlyArray<Uint8Array> = []) => {
  const bytes = Protocol.encodeObject({ refs, blob: new TextEncoder().encode(blob) });
  return { id: await sha256(bytes), bytes };
};

export const kvKey = (name: string) => sha256(name);

export const api = CacheApi;

export const seedCacheTenants = async () => {
  await seedTenant("1001", "acme");
  await seedTenant("2002", "globex");
  await seedTenant("3003", "pending-co", { status: "pending" });
  await seedTenant("4004", "revoked-co", { status: "revoked" });
  await seedTenant("5005", "custom", {
    rules: [{ repository: "custom/*", ref: "refs/heads/release/*" }],
  });
  await seedTenant("6006", "spender", { overQuota: "egress" });
  await seedTenant("7007", "hoarder", { overQuota: "storage" });
};
