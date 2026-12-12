import type { Tenant } from "@warmbuild/api";
import type { ReactNode } from "react";
import { Card, CodeBlock, LinkButton, Stack, Steps, Text } from "../primitives/index.ts";
import { call } from "./api.ts";
import type { FillState } from "./first-warm.ts";
import { useLoad } from "./hooks.tsx";
import { fillStep } from "./overview-fill-step.tsx";

interface GetStartedProps {
  readonly tenant: Tenant;
  readonly installUrl: string | null;
  readonly workflow: ReactNode;
  readonly available: boolean;
  readonly actionAdded: boolean;
  readonly fill: FillState;
  readonly lastReportedRepository: string | undefined;
}

const MAC_STEPS = `curl -fsSL ${window.location.origin}/install.sh | sh`;

export function GetStarted({
  tenant,
  installUrl,
  workflow,
  available,
  actionAdded,
  fill,
  lastReportedRepository,
}: GetStartedProps) {
  const team = useLoad(
    () => call((c) => c.account.team({ params: { tenantId: tenant.id } })),
    [tenant.id],
  );
  // Members cannot read the team page; their Mac step then stays open.
  const macBuilt = team.data?.developers.some((developer) => developer.builds > 0) ?? false;
  return (
    <Card
      title="Get to the first warm build"
      description="Five steps. This list stays until the first CI run that reads the cache, and then says how much faster it was."
    >
      <Steps
        label="Setup"
        steps={[
          {
            title: <>Install the GitHub App on {tenant.login}</>,
            done: tenant.installed,
            body:
              !tenant.installed && installUrl ? (
                <div>
                  <LinkButton size="sm" variant="primary" href={installUrl}>
                    Install on GitHub
                  </LinkButton>
                </div>
              ) : undefined,
          },
          {
            title: "Account approved",
            done: tenant.status === "approved",
            body:
              tenant.status === "approved"
                ? undefined
                : "Set up the workflow meanwhile: until the account is approved, builds run without the cache and nothing fails.",
          },
          {
            title: "Add the Action to a workflow",
            done: actionAdded,
            body: actionAdded ? undefined : (
              <Stack gap={3}>
                <div>
                  <LinkButton size="sm" variant="primary" href={`#/t/${tenant.id}/setup`}>
                    Set up CI for a repository
                  </LinkButton>
                </div>
                <Text size="sm" tone="muted">
                  Warmbuild reads the repository's workflows and shows the exact change to review
                  and commit. Or add it yourself:
                </Text>
                {workflow}
              </Stack>
            ),
          },
          fillStep({
            tenantId: tenant.id,
            fill,
            added: actionAdded,
            available,
            repository: lastReportedRepository,
          }),
          {
            title: "Build on your Mac with the same cache",
            done: macBuilt,
            body: macBuilt ? undefined : (
              <Stack gap={3}>
                <Text size="sm" tone="muted">
                  Optional. Local Xcode builds read what CI compiled on the default branch. In the
                  repository:
                </Text>
                <CodeBlock name="Terminal" code={MAC_STEPS} />
              </Stack>
            ),
          },
        ]}
      />
    </Card>
  );
}
