import { expect } from "vitest";
import type { McpUser } from "../src/user.ts";
import { handleMcp, MCP_URL, readRpc, rpcHeaders } from "./helpers.ts";

// A 2025-06-18 session, as Claude and Cursor open one: initialize, then calls with the session id.
// Every call goes to a new server, as a request may land on another Worker isolate.
export const session = async (user: McpUser) => {
  const init = await handleMcp(
    new Request(MCP_URL, {
      method: "POST",
      headers: rpcHeaders(),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
    }),
    user,
  );
  expect(init.status).toBe(200);
  const body = await readRpc(init);
  expect(body.result.protocolVersion).toBe("2025-06-18");
  const sessionId = init.headers.get("mcp-session-id")!;
  expect(sessionId).toBeTruthy();
  let id = 1;
  const rpc = (method: string, params?: unknown, as: McpUser = user, sid = sessionId) =>
    handleMcp(
      new Request(MCP_URL, {
        method: "POST",
        headers: rpcHeaders({ "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" }),
        body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
      }),
      as,
    );
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await rpc("tools/call", { name, arguments: args });
    expect(response.status).toBe(200);
    const result = (await readRpc(response)).result;
    return {
      isError: result.isError as boolean,
      data: result.structuredContent as any,
      text: result.content[0]?.text as string,
    };
  };
  return { sessionId, rpc, call, info: body.result };
};
