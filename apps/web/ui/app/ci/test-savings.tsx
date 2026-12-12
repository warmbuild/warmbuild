import type { SelectionView, TestCacheView } from "@warmbuild/api";
import { Card, Stack, Stat, Stats, Table, Text, Truncate } from "../../primitives/index.ts";
import { count, duration, percent } from "../format.ts";

export function TestSelection({
  s,
  repository,
}: {
  readonly s: SelectionView;
  readonly repository: string;
}) {
  return (
    <Card
      title="Test selection"
      description="Pull requests run the tests their change can reach; the default branch runs everything. A miss is a default-branch failure in a test that a merged pull request skipped."
    >
      <Stack gap={4}>
        <Stats label="Test selection">
          <Stat label="Pull-request jobs" value={count(s.jobs)} />
          <Stat
            label="Median tests run"
            value={
              s.ranAll === s.jobs ? "all" : `${count(s.medianSelected)} of ${count(s.medianTotal)}`
            }
            sub={s.ranAll === s.jobs ? undefined : percent(s.medianShare, 1)}
          />
          <Stat
            label="Test time saved"
            value={s.savedMs > 0 ? `~${duration(s.savedMs)}` : "–"}
            sub={`~${duration(s.savedMsPerJob)} per job`}
          />
          <Stat
            label="Misses"
            value={`${s.misses.length} of ${s.checkedFailures}`}
            sub="default-branch failures checked"
          />
        </Stats>
        <Text size="sm" tone="muted">
          {s.ranAll} of {s.jobs} jobs ran everything (a manifest, a resource or many files changed).
          Saved time is estimated from jobs that ran everything.
        </Text>
        {s.misses.length > 0 && (
          <Card flush>
            <Table
              caption="Misses"
              rows={s.misses}
              rowKey={(m) => `${m.test}-${m.pr}-${m.runId}`}
              columns={[
                {
                  key: "test",
                  header: "Failed test",
                  truncate: true,
                  cell: (m) => <Truncate text={m.test} mono />,
                },
                {
                  key: "pr",
                  header: "Skipped by",
                  shrink: true,
                  cell: (m) => (
                    <a className="link" href={`https://github.com/${repository}/pull/${m.pr}`}>
                      #{m.pr}
                    </a>
                  ),
                },
                {
                  key: "on",
                  header: "Failed on",
                  shrink: true,
                  cell: (m) => (
                    <a
                      className="link"
                      href={`https://github.com/${repository}/actions/runs/${m.runId}`}
                    >
                      <Text as="span" mono size="sm">
                        {m.sha.slice(0, 7)}
                      </Text>
                    </a>
                  ),
                },
              ]}
            />
          </Card>
        )}
      </Stack>
    </Card>
  );
}

export function TestCache({ t }: { readonly t: TestCacheView }) {
  return (
    <Card
      title="Test cache"
      description="A test target whose built products, destination and Xcode match an earlier passing run is not run again; the job reports that run's result. Counted apart from test selection."
    >
      <Stack gap={4}>
        <Stats label="Test cache">
          <Stat label="Jobs" value={count(t.jobs)} sub={`${count(t.nothingRan)} ran no tests`} />
          <Stat
            label="Targets reused"
            value={`${count(t.reusedTargets)} of ${count(t.reusedTargets + t.ranTargets)}`}
          />
          <Stat
            label="Test time saved"
            value={t.savedMs > 0 ? duration(t.savedMs) : "–"}
            sub={`${duration(t.savedMsPerJob)} per job (median)`}
          />
        </Stats>
        <Text size="sm" tone="muted">
          Saved time is what the reused targets took when they passed. Simulator boots the job
          skipped are not counted.
        </Text>
      </Stack>
    </Card>
  );
}
