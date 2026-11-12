-- One row per CI job that ran the Action: the CiReport JSON (packages/api/src/CiReport.ts) and the
-- columns the dashboard filters on. The usage sweep deletes rows older than 90 days.
CREATE TABLE ci_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  repository TEXT NOT NULL,
  ref TEXT NOT NULL,
  -- owner/repo/run_id/attempt, from the session.
  build TEXT NOT NULL,
  job TEXT NOT NULL,
  sha TEXT NOT NULL,
  event TEXT NOT NULL,
  pr INTEGER,
  started_at INTEGER NOT NULL,
  wall_ms INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (tenant_id, build, job, started_at)
);
CREATE INDEX ci_reports_repo ON ci_reports (tenant_id, repository, created_at);
CREATE INDEX ci_reports_created ON ci_reports (created_at);
