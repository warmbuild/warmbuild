import { signJson, verifyJson } from "./crypto.ts";

// The sign-in the dashboard hands back to the MCP Worker after GitHub: who signed in, for which
// pending authorization (`state`, bound to the browser by the MCP Worker), for two minutes. Signed
// with the shared session secret under its own purpose, so no other token is ever a grant.

export const MCP_GRANT_SECONDS = 120;

export interface McpGrant {
  readonly state: string;
  readonly userId: string;
  readonly login: string;
  readonly isAdmin: boolean;
}

const key = (secret: string) => `mcp-grant:${secret}`;

export const signMcpGrant = (secret: string, grant: McpGrant, now = Date.now()) =>
  signJson(key(secret), { ...grant, exp: now + MCP_GRANT_SECONDS * 1000 });

export const verifyMcpGrant = async (
  secret: string,
  token: string,
  state: string,
  now = Date.now(),
): Promise<McpGrant | undefined> => {
  const value = (await verifyJson(key(secret), token)) as (McpGrant & { exp: number }) | undefined;
  if (!value || value.state !== state || typeof value.exp !== "number" || value.exp < now)
    return undefined;
  return {
    state: value.state,
    userId: String(value.userId),
    login: String(value.login),
    isAdmin: value.isAdmin === true,
  };
};
