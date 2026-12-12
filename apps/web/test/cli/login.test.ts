import { sha256Hex } from "@warmbuild/backend/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { api, makeTestApp, signIn, testEnv, type App } from "../helpers.ts";

let app: App;

beforeAll(async () => {
  app = makeTestApp();
  for (const code of ["code-admin", "code-alice", "code-bob", "code-eve"]) {
    await signIn(app, code);
  }
});

describe("CLI login", () => {
  it("trades a GitHub token for a read-only API token", async () => {
    const r = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_bob" },
      false,
    );
    expect(r.status).toBe(200);
    expect(r.body.tenant).toBe("acme500");
    const row = await testEnv.DB.prepare(
      "SELECT can_write, tenant_id FROM api_tokens WHERE hash = ?",
    )
      .bind(await sha256Hex(r.body.token))
      .first();
    expect(row).toEqual({ can_write: 0, tenant_id: "500" });
  });

  it("gives a write token to an account admin who asks, and to nobody else", async () => {
    expect(
      (
        await api(app, undefined)(
          "POST",
          "/api/cli/login",
          { githubToken: "gho_bob", write: true },
          false,
        )
      ).status,
    ).toBe(403);
    const r = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_alice", tenant: "acme500", write: true },
      false,
    );
    expect(r.status).toBe(200);
    const row = await testEnv.DB.prepare("SELECT can_write FROM api_tokens WHERE hash = ?")
      .bind(await sha256Hex(r.body.token))
      .first();
    expect(row).toEqual({ can_write: 1 });
  });

  it("asks which account when there are several, and refuses bad GitHub tokens", async () => {
    const several = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_alice" },
      false,
    );
    expect(several.status).toBe(409);
    expect(several.body.tenants.sort()).toEqual(["acme500", "alice"]);
    expect(
      (
        await api(app, undefined)(
          "POST",
          "/api/cli/login",
          { githubToken: "gho_alice", tenant: "ALICE" },
          false,
        )
      ).body.tenant,
    ).toBe("alice");
    expect(
      (await api(app, undefined)("POST", "/api/cli/login", { githubToken: "gho_nobody" }, false))
        .status,
    ).toBe(401);
    expect(
      (
        await api(app, undefined)(
          "POST",
          "/api/cli/login",
          { githubToken: "ghu_other_alice", tenant: "acme500", write: true },
          false,
        )
      ).status,
    ).toBe(401);
    const other = await api(app, undefined)(
      "POST",
      "/api/cli/login",
      { githubToken: "gho_eve", tenant: "acme500" },
      false,
    );
    expect(other.status).toBe(403);
    expect(other.body.message).toBe("no access to acme500; you can use: acme600");
  });
});
