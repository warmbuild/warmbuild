-- Developers who read the cache without belonging to the account: a collaborator on one of its
-- repositories (checked with the account's GitHub App installation, at login and daily) or someone
-- who redeemed an invite link. `repository` is owner/name in lower case, or `*` (an invite for the
-- whole account). A row is live while revoked_at is NULL and expires_at is NULL or in the future.
CREATE TABLE repo_access (
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  repository TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('github', 'invite')),
  invite_id TEXT,
  created_at INTEGER NOT NULL,
  -- When GitHub last confirmed the collaborator (source github).
  checked_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  PRIMARY KEY (tenant_id, user_id, repository, source)
);
CREATE INDEX repo_access_user ON repo_access (user_id);
CREATE INDEX repo_access_checked ON repo_access (source, checked_at);

-- Invite links an account admin hands to people without GitHub access to the repository. The code
-- is shown once; only its sha256 is kept. Access granted through an invite ends with it.
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  repository TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  uses INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX invites_tenant ON invites (tenant_id);

-- Developers an admin revoked on the team page: no repository access and no new tokens until an
-- admin restores them, whatever GitHub says.
CREATE TABLE access_blocks (
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  blocked_by TEXT NOT NULL,
  blocked_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);

-- `account`: the account's whole cache (members, as before). `repositories`: read-only, and only
-- while the user has live repo_access rows on the account.
ALTER TABLE api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'account';
