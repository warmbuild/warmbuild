import { signJson, verifyJson } from "./crypto.ts";

export const MCP_GRANT_SECONDS = 120;

export interface McpGrant {
  readonly state: string;
  readonly userId: string;
  readonly login: string;
  readonly isAdmin: boolean;
}

// Its own purpose, so no other token signed with the session secret is ever a grant.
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
