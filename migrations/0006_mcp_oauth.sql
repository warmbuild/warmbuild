-- The MCP server's OAuth state (apps/mcp/src/OAuthStore.ts): registered clients, grants, tokens and
-- consent transactions of @cloudflare/workers-oauth-provider, which expects a KV namespace and gets
-- this table behind the same interface. Values are the provider's own records: token and secret
-- values appear only as hashes. `expires_at` is in seconds, as KV's expiration.
CREATE TABLE mcp_oauth (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  metadata TEXT,
  expires_at INTEGER
);
CREATE INDEX mcp_oauth_expires ON mcp_oauth (expires_at) WHERE expires_at IS NOT NULL;
