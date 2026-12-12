import { verifyMcpGrant } from "@warmbuild/backend/mcp-grant";
import { describe, expect, it } from "vitest";
import { BASE, makeTestApp, signIn, testEnv } from "./helpers.ts";

const STATE = "Abc_def-0123456789abcdefghij";

describe("GET /auth/mcp", () => {
  const app = makeTestApp();

  it("sends a signed-out user through GitHub sign-in and back here", async () => {
    const response = await app.fetch(new Request(`${BASE}/auth/mcp?state=${STATE}`));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `/auth/github/login?next=${encodeURIComponent(`/auth/mcp?state=${STATE}`)}`,
    );
  });

  it("hands a signed-in user back to the MCP server with a grant for that state only", async () => {
    const cookie = await signIn(app, "code-bob");
    const response = await app.fetch(
      new Request(`${BASE}/auth/mcp?state=${STATE}`, { headers: { cookie } }),
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://mcp.test/callback");
    expect(location.searchParams.get("state")).toBe(STATE);
    const grant = location.searchParams.get("grant")!;
    expect(await verifyMcpGrant(testEnv.SESSION_SECRET, grant, STATE)).toEqual({
      state: STATE,
      userId: "11",
      login: "bob",
      isAdmin: false,
    });
    expect(
      await verifyMcpGrant(testEnv.SESSION_SECRET, grant, "another-state-0123456789"),
    ).toBeUndefined();
    expect(
      await verifyMcpGrant(testEnv.SESSION_SECRET, grant, STATE, Date.now() + 121_000),
    ).toBeUndefined();
  });

  it("refuses a malformed state", async () => {
    expect((await app.fetch(new Request(`${BASE}/auth/mcp?state=%3Cscript%3E`))).status).toBe(400);
  });
});
