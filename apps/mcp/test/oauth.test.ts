import { signMcpGrant } from "@warmbuild/backend/mcp-grant";
import { SELF } from "cloudflare:test";
import { Effect, Layer, Schema } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { beforeAll, describe, expect, it } from "vitest";
import { history } from "./fixtures.ts";
import { bob, MCP_URL, readRpc, rpcHeaders, seed, testEnv } from "./helpers.ts";

beforeAll(async () => {
  await seed(history());
});

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .filter((c) => !c.endsWith("="));

// What an MCP client and its user do: discover, register, consent, sign in on the dashboard (here:
// the grant the dashboard signs), and trade the code for a token with PKCE.
const signInAsBob = async () => {
  const challenge = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers: rpcHeaders(),
    body: "{}",
  });
  expect(challenge.status).toBe(401);
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(
    challenge.headers.get("www-authenticate") ?? "",
  )![1]!;
  const resource = (await (await SELF.fetch(metadataUrl)).json()) as {
    resource: string;
    authorization_servers: Array<string>;
  };
  expect(resource.resource).toBe(MCP_URL);
  const as = (await (
    await SELF.fetch(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)
  ).json()) as Record<string, string>;

  const redirectUri = "https://client.test/callback";
  const client = (await (
    await SELF.fetch(as.registration_endpoint!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Test <Agent>",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      }),
    })
  ).json()) as { client_id: string };

  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const codeChallenge = b64url(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  const authorize = new URL(as.authorization_endpoint!);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state: "xyz",
    scope: "read",
    resource: MCP_URL,
  }))
    authorize.searchParams.set(k, v);
  const consent = await SELF.fetch(authorize, { redirect: "manual" });
  expect(consent.status).toBe(200);
  const html = await consent.text();
  expect(html).toContain("Test &#60;Agent&#62;");
  expect(html).toContain("client.test");
  const handle = /name="handle" value="([^"]+)"/.exec(html)![1]!;
  const jar = cookiesOf(consent);

  // A forged form without the browser's binding cookie does nothing.
  const forged = await SELF.fetch(as.authorization_endpoint!, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({ handle, decision: "approve" }),
  });
  expect(forged.status).toBe(400);

  const approved = await SELF.fetch(as.authorization_endpoint!, {
    method: "POST",
    redirect: "manual",
    headers: { cookie: jar.join("; ") },
    body: new URLSearchParams({ handle, decision: "approve" }),
  });
  expect(approved.status).toBe(302);
  const toWeb = new URL(approved.headers.get("location")!);
  expect(`${toWeb.origin}${toWeb.pathname}`).toBe("https://web.test/auth/mcp");
  const state = toWeb.searchParams.get("state")!;
  jar.push(...cookiesOf(approved));

  const grant = await signMcpGrant(testEnv.SESSION_SECRET, {
    state,
    userId: bob.userId,
    login: bob.login,
    isAdmin: false,
  });
  const callbackUrl = `https://mcp.test/callback?state=${encodeURIComponent(state)}&grant=${encodeURIComponent(grant)}`;
  // Another browser (no binding cookie) cannot use a leaked grant.
  expect((await SELF.fetch(callbackUrl, { redirect: "manual" })).status).toBe(400);
  const back = await SELF.fetch(callbackUrl, {
    redirect: "manual",
    headers: { cookie: jar.join("; ") },
  });
  expect(back.status).toBe(302);
  const toClient = new URL(back.headers.get("location")!);
  expect(toClient.origin + toClient.pathname).toBe(redirectUri);
  expect(toClient.searchParams.get("state")).toBe("xyz");

  const token = (await (
    await SELF.fetch(as.token_endpoint!, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: toClient.searchParams.get("code")!,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: MCP_URL,
      }),
    })
  ).json()) as { access_token: string; refresh_token: string; scope: string };
  expect(token.scope).toBe("read");
  expect(token.refresh_token).toBeTruthy();
  return token.access_token;
};

describe("OAuth and the MCP handshake", () => {
  it("signs in through consent and the dashboard, then initializes, lists tools and calls one (2025-06-18)", async () => {
    const accessToken = await signInAsBob();
    const auth = { authorization: `Bearer ${accessToken}` };
    const init = await SELF.fetch(MCP_URL, {
      method: "POST",
      headers: rpcHeaders(auth),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "claude-test", version: "1" },
        },
      }),
    });
    expect(init.status).toBe(200);
    const session = {
      ...auth,
      "mcp-session-id": init.headers.get("mcp-session-id")!,
      "mcp-protocol-version": "2025-06-18",
    };
    expect(
      (
        await SELF.fetch(MCP_URL, {
          method: "POST",
          headers: rpcHeaders(session),
          body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        })
      ).status,
    ).toBe(202);
    const tools = await readRpc(
      await SELF.fetch(MCP_URL, {
        method: "POST",
        headers: rpcHeaders(session),
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
    );
    expect(tools.result.tools).toHaveLength(7);
    const call = await readRpc(
      await SELF.fetch(MCP_URL, {
        method: "POST",
        headers: rpcHeaders(session),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "list_repositories", arguments: {} },
        }),
      }),
    );
    expect(call.result.structuredContent.repositories[0]).toMatchObject({
      repository: "acme/app",
      account: "acme",
    });
  });

  it("works with Effect's MCP client on the sessionless 2026-07-28 revision", async () => {
    const accessToken = await signInAsBob();
    const program = Effect.gen(function* () {
      const client = yield* McpClient.McpClient;
      const tools = yield* client.listTools();
      const tool = tools.find((t) => t.name === "tests")!;
      const result = yield* client.callTool({
        tool,
        arguments: { repository: "acme/app", kind: "failing" },
      });
      return { protocol: client.protocolVersion, count: tools.length, result };
    });
    const client = McpClient.layerHttp({
      name: "test",
      version: "1",
      url: MCP_URL,
      protocol: McpProtocol.v2026_07_28,
      headers: { authorization: `Bearer ${accessToken}` },
    }).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(
        Layer.succeed(FetchHttpClient.Fetch, ((input: RequestInfo | URL, init?: RequestInit) =>
          SELF.fetch(input as string, init)) as typeof fetch),
      ),
    );
    const out = await Effect.runPromise(program.pipe(Effect.provide(client), Effect.scoped));
    expect(out.protocol).toBe("2026-07-28");
    expect(out.count).toBe(7);
    expect(Schema.is(Schema.Struct({ isError: Schema.Boolean }))(out.result)).toBe(true);
    expect((out.result as { structuredContent: any }).structuredContent.tests[0].id).toBe(
      "AppTests/Cart/testTotal()",
    );
  });

  it("rejects requests without a valid token", async () => {
    const response = await SELF.fetch(MCP_URL, {
      method: "POST",
      headers: rpcHeaders({ authorization: "Bearer nope" }),
      body: "{}",
    });
    expect(response.status).toBe(401);
  });
});
