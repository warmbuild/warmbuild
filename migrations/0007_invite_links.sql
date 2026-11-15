-- Invite links the site admin hands out (warmbuild.dev/r/<code>): an account that installs the
-- GitHub App through one gets credit and is approved without waiting. `code` is the slug in the
-- URL, lower case. A link takes redemptions while it is not disabled, not expired and has fewer
-- than max_redemptions rows in invite_redemptions (counted, so the cap holds under concurrency).
CREATE TABLE invite_links (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  -- Where the link went out: a channel or a person ("twitter", "ios-dev-slack", "jane").
  label TEXT NOT NULL DEFAULT '',
  credit_cents INTEGER NOT NULL CHECK (credit_cents >= 0),
  max_redemptions INTEGER NOT NULL CHECK (max_redemptions > 0),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  disabled_at INTEGER
);

-- One redemption per tenant, whatever the link.
CREATE TABLE invite_redemptions (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants (id),
  invite_link_id TEXT NOT NULL REFERENCES invite_links (id),
  -- The GitHub user who brought the account in.
  user_id TEXT NOT NULL,
  credit_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX invite_redemptions_link ON invite_redemptions (invite_link_id);

-- A signed-in user who arrived through a link and has not installed the App yet. The installation
-- webhook names the user who installed (sender) and redeems the claim for the new account.
CREATE TABLE invite_claims (
  user_id TEXT PRIMARY KEY,
  invite_link_id TEXT NOT NULL REFERENCES invite_links (id),
  claimed_at INTEGER NOT NULL
);

-- Credit, in integer cents. The balance is the sum; a charge is a negative row. `reason`: invite
-- (an invite link), grant (the admin), usage (billing, later).
CREATE TABLE credit_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  amount_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  invite_link_id TEXT REFERENCES invite_links (id),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX credit_ledger_tenant ON credit_ledger (tenant_id, created_at);
-- An invite credits a tenant once.
CREATE UNIQUE INDEX credit_ledger_invite ON credit_ledger (tenant_id) WHERE reason = 'invite';

-- The code of the link the account came through, kept after the link is gone.
ALTER TABLE tenants ADD COLUMN invite_code TEXT;

-- Site-wide settings the admin changes in the dashboard. auto_approve: '1' approves every new
-- installation at the default quotas; '0' leaves it pending for the admin (invite links still
-- approve).
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO settings (key, value) VALUES ('auto_approve', '1');
