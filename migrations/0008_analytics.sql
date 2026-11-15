-- A tenant's firsts, for the Growth page's funnel and retention (docs/analytics.md): approved,
-- first_ci_session (an Actions job signed in), first_write, first_hit (an action-cache hit),
-- first_warm_pr (a pull-request build with at least as many hits as misses). Written once, by
-- whichever Worker sees it first; the events dataset gets the same moments with more detail.
CREATE TABLE tenant_milestones (
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, name)
);
CREATE INDEX tenant_milestones_name ON tenant_milestones (name, at);

-- Accounts approved before this table: their last change is the closest date there is.
INSERT INTO tenant_milestones (tenant_id, name, at) SELECT id, 'approved', updated_at FROM tenants WHERE status = 'approved';
