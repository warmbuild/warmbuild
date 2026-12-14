import { Option, Schema } from "effect";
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

const SignedGrant = Schema.Struct({
  state: Schema.String,
  userId: Schema.String,
  login: Schema.String,
  isAdmin: Schema.Boolean,
  exp: Schema.Number,
});
const decodeGrant = Schema.decodeUnknownOption(SignedGrant);

export const verifyMcpGrant = async (
  secret: string,
  token: string,
  state: string,
  now = Date.now(),
): Promise<McpGrant | undefined> => {
  const verified = await verifyJson(key(secret), token);
  const decoded = decodeGrant(verified);
  if (Option.isNone(decoded)) return undefined;
  const { exp, ...grant } = decoded.value;
  const current = grant.state === state && exp >= now;
  return current ? grant : undefined;
};
