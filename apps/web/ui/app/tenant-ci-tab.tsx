import { EmptyState, LinkButton, Select, SkeletonCard, Stack } from "../primitives/index.ts";
import { call } from "./api.ts";
import { CiInsights } from "./ci/ci.tsx";
import { Problem, useLoad } from "./hooks.tsx";

export function CiTab({
  tenantId,
  repository,
}: {
  readonly tenantId: string;
  readonly repository: string | undefined;
}) {
  const repos = useLoad(
    () => call((c) => c.account.repositories({ params: { tenantId } })),
    [tenantId],
  );
  const chosen = repository ?? repos.data?.[0]?.repository;
  const insights = useLoad(
    () =>
      chosen
        ? call((c) => c.account.insights({ params: { tenantId }, query: { repository: chosen } }))
        : Promise.resolve(undefined),
    [tenantId, chosen],
  );
  if (repos.error) return <Problem error={repos.error} onRetry={repos.reload} />;
  if (!repos.data) return <SkeletonCard rows={4} label="Loading repositories" />;
  if (repos.data.length === 0) {
    return (
      <EmptyState
        icon="chart"
        level={2}
        title="No CI reports yet"
        description="After each job, the Action reads Xcode’s build logs and result bundles and uploads a summary: task names, target names, durations, counts and sizes, never source code or logs. Reports appear here after the first job finishes."
        action={
          <LinkButton href="/docs/ci/" size="sm">
            Set up the Action
          </LinkButton>
        }
      />
    );
  }
  const picker = (
    <Select
      width={320}
      label="Repository"
      size="sm"
      value={chosen}
      onChange={(e) =>
        (window.location.hash = `#/t/${tenantId}/ci/${e.target.value.split("/").map(encodeURIComponent).join("/")}`)
      }
      options={repos.data.map((r) => ({
        value: r.repository,
        label: `${r.repository} (${r.reports} reports)`,
      }))}
    />
  );
  if (insights.error)
    return (
      <Stack gap={6}>
        {picker}
        <Problem error={insights.error} onRetry={insights.reload} />
      </Stack>
    );
  if (!insights.data)
    return (
      <Stack gap={6}>
        {picker}
        <SkeletonCard rows={5} label="Loading the CI report" />
      </Stack>
    );
  return <CiInsights key={chosen} insights={insights.data} filters={picker} tenantId={tenantId} />;
}
