-- The test-result cache: one row per test target key that passed, per repository and the ref that
-- recorded it. `trusted` rows come from jobs that may write the cache and count for every job; the
-- others only for jobs on the same ref. The usage sweep deletes rows older than 30 days.
CREATE TABLE test_results (
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  repository TEXT NOT NULL,
  key TEXT NOT NULL,
  ref TEXT NOT NULL,
  trusted INTEGER NOT NULL,
  target TEXT NOT NULL,
  run_id TEXT NOT NULL,
  run_attempt INTEGER NOT NULL,
  sha TEXT NOT NULL,
  tests INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, repository, key, ref)
);
CREATE INDEX test_results_created ON test_results (created_at);
