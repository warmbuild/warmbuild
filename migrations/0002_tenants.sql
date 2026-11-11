-- GitHub user and account ids are kept as TEXT: they are opaque to Warmbuild.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  name TEXT,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL
);

-- A GitHub account (organisation or user) that installed the GitHub App.
CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('Organization', 'User')),
  installation_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'revoked')),
  -- Store regions, JSON array in order of preference; the first is home (docs/architecture.md).
  regions TEXT NOT NULL DEFAULT '["enam"]',
  -- Bytes written in the last 14 days (what the store can hold), bytes read and operations per month.
  quota_storage_bytes INTEGER NOT NULL DEFAULT 53687091200,
  quota_egress_bytes INTEGER NOT NULL DEFAULT 536870912000,
  quota_ops INTEGER NOT NULL DEFAULT 20000000,
  -- Set by the usage sweep: which quota is used up, if any.
  over_quota TEXT,
  usage_storage_bytes INTEGER NOT NULL DEFAULT 0,
  usage_egress_bytes INTEGER NOT NULL DEFAULT 0,
  usage_ops INTEGER NOT NULL DEFAULT 0,
  usage_swept_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tenants_login ON tenants (login);

CREATE TABLE memberships (
  user_id TEXT NOT NULL REFERENCES users (id),
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, tenant_id)
);
CREATE INDEX memberships_tenant ON memberships (tenant_id);

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  -- sha256 of the token, hex. The token itself is shown once and never stored.
  hash TEXT NOT NULL UNIQUE,
  can_write INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX api_tokens_tenant ON api_tokens (tenant_id);

-- Who may write. A CI session writes when one rule matches its repository and ref. `@default` as
-- the ref means the repository's default branch. With no rows a tenant gets the default rule
-- (any repository, its default branch).
CREATE TABLE write_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  repository TEXT NOT NULL DEFAULT '*',
  ref TEXT NOT NULL DEFAULT '@default',
  created_at INTEGER NOT NULL
);
CREATE INDEX write_rules_tenant ON write_rules (tenant_id);

CREATE TABLE admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  admin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  tenant_id TEXT,
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX admin_audit_at ON admin_audit (at);
