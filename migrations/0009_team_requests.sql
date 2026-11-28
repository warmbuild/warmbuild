-- Team plan requests from the landing page's pricing form (POST /api/team-requests), collected
-- while billing is not open. The owner answers each one by email. No IP address is stored.
CREATE TABLE team_requests (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  email TEXT NOT NULL,
  organization TEXT NOT NULL DEFAULT '',
  -- One of 1-5, 6-20, 21-100, 100+ (ui/content/team-request.ts), or '' when not given.
  size TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  -- The page the form was sent from, from the Referer: a path on this site.
  page TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX team_requests_created_at ON team_requests (created_at);
