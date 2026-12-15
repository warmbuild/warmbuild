import { EmptyState, LinkButton, Select, Stack } from "@warmbuild/ui";
import { CiInsights } from "./ci/ci.tsx";
import { CiSkeleton } from "./ci/ci-skeleton.tsx";
import { insightsKey, tenantKey, tenantLoaders } from "./first-screen.ts";
import { Problem, useLoad } from "./hooks.tsx";

export function CiTab({
  tenantId,
  repository,
}: {
  readonly tenantId: string;
  readonly repository: string | undefined;
}) {
  const loads = tenantLoaders(tenantId);
  const repos = useLoad(loads.repositories, [tenantId], tenantKey("repositories", tenantId));
  const chosen = repository ?? repos.data?.[0]?.repository;
  const insights = useLoad(
    () => (chosen ? loads.insights(chosen) : Promise.resolve(undefined)),
    [tenantId, chosen],
    chosen ? insightsKey(tenantId, chosen) : undefined,
  );
  if (repos.error) return <Problem error={repos.error} onRetry={repos.reload} />;
  if (!repos.data) return <CiSkeleton filters />;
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
        <CiSkeleton filters={false} />
      </Stack>
    );
  return <CiInsights key={chosen} insights={insights.data} filters={picker} tenantId={tenantId} />;
}
