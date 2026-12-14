import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { DefaultBranch } from "../src/github.ts";
import { JwksSource } from "../src/session/oidc.ts";
import {
  exchange,
  makeTestApp,
  oidcToken,
  otherKey,
  seedCacheTenants,
  seedToken,
  session,
} from "./helpers.ts";

beforeAll(seedCacheTenants);

describe("session exchange", () => {
  it("gives a writer session to the default branch of an approved tenant", async () => {
    const { app } = makeTestApp();
    const s = await session(app);
    expect(s.tenant).toBe("acme");
    expect(s.tenantId).toBe("1001");
    expect(s.canWrite).toBe(true);
    expect(s.expiresAt - Date.now()).toBeLessThanOrEqual(2 * 60 * 60 * 1000);
  });

  it("makes other branches and pull requests read-only", async () => {
    const { app } = makeTestApp();
    expect((await session(app, { ref: "refs/heads/feature" })).canWrite).toBe(false);
    expect(
      (await session(app, { ref: "refs/pull/1/merge", event_name: "pull_request" })).canWrite,
    ).toBe(false);
    expect((await session(app, { event_name: "pull_request_target" })).canWrite).toBe(false);
  });

  it("writes only from events that build trusted code, even on the default branch", async () => {
    const { app } = makeTestApp();
    for (const event_name of ["push", "schedule", "workflow_dispatch"]) {
      expect((await session(app, { event_name })).canWrite).toBe(true);
    }
    for (const event_name of ["workflow_run", "issue_comment", "pull_request_review", "release"]) {
      expect((await session(app, { event_name })).canWrite).toBe(false);
    }
  });

  it("uses the repository's default branch when GitHub knows it", async () => {
    const { app } = makeTestApp({ overrides: { defaultBranch: DefaultBranch.fixed("trunk") } });
    expect((await session(app, { ref: "refs/heads/trunk" })).canWrite).toBe(true);
    expect((await session(app, { ref: "refs/heads/main" })).canWrite).toBe(false);
  });

  it("applies a tenant's own write rules", async () => {
    const { app } = makeTestApp();
    const owner = {
      repository_owner: "custom",
      repository_owner_id: "5005",
      repository: "custom/ios",
    };
    expect((await session(app, { ...owner, ref: "refs/heads/release/1.2" })).canWrite).toBe(true);
    expect((await session(app, { ...owner, ref: "refs/heads/main" })).canWrite).toBe(false);
  });

  it("answers not approved for pending, revoked and unknown accounts", async () => {
    const { app } = makeTestApp();
    for (const id of ["3003", "4004", "9999"]) {
      const r = await exchange(app, {
        kind: "oidc",
        token: await oidcToken({ repository_owner_id: id }),
      });
      expect(r.status).toBe(403);
      expect(r.body._tag).toBe("NotApproved");
    }
  });

  it("rejects bad OIDC tokens", async () => {
    const { app } = makeTestApp();
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      await oidcToken({ aud: "someone-else" }),
      await oidcToken({ iss: "https://evil.example" }),
      await oidcToken({ exp: now - 3600 }),
      await oidcToken({}, otherKey),
      "not.a.token",
    ];
    for (const token of bad)
      expect((await exchange(app, { kind: "oidc", token })).status).toBe(401);
  });

  it("refetches the key set for an unknown key id at most once a minute", async () => {
    let fetches = 0;
    const jwks = Layer.succeed(JwksSource, {
      fetch: Effect.sync(() => {
        fetches++;
        return [];
      }),
    });
    const { app } = makeTestApp({ overrides: { jwks } });
    for (const attempt of [1, 2]) {
      const r = await exchange(app, { kind: "oidc", token: await oidcToken() });
      expect([attempt, r.status]).toEqual([attempt, 401]);
      expect(r.body).toMatchObject({ message: "OIDC token rejected: unknown signing key" });
    }
    expect(fetches).toBe(1);
  });

  it("exchanges API tokens, read-only unless for writing; refuses revoked or expired", async () => {
    const { app } = makeTestApp();
    await seedToken("1001", "wbt_reader");
    await seedToken("1001", "wbt_writer", { canWrite: true });
    await seedToken("1001", "wbt_revoked", { revoked: true });
    await seedToken("1001", "wbt_expired", { expiresAt: Date.now() - 1000 });
    expect((await exchange(app, { kind: "apiToken", token: "wbt_reader" })).body.canWrite).toBe(
      false,
    );
    expect((await exchange(app, { kind: "apiToken", token: "wbt_writer" })).body.canWrite).toBe(
      true,
    );
    expect((await exchange(app, { kind: "apiToken", token: "wbt_revoked" })).status).toBe(401);
    expect((await exchange(app, { kind: "apiToken", token: "wbt_expired" })).status).toBe(401);
    expect((await exchange(app, { kind: "apiToken", token: "wbt_unknown" })).status).toBe(401);
  });
});

describe("usage pool", () => {
  it("counts a public repository's sessions as open source, the rest as standard", async () => {
    const { app, events } = makeTestApp();
    await session(app, { repository_visibility: "public" });
    await session(app, { repository_visibility: "private" });
    await session(app, { repository_visibility: "internal" });
    await session(app);
    const pools = events.filter((e) => e.kind === "session").map((e) => e.pool);
    expect(pools).toEqual(["open-source", "standard", "standard", "standard"]);
  });
});
