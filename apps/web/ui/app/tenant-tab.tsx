import type { Me, Tenant } from "@warmbuild/api";
import { CiSetup } from "./ci-setup/ci-setup.tsx";
import { CrashPage } from "./crashes/crashes.tsx";
import { Overview } from "./overview/overview.tsx";
import { Rules, Tokens } from "./settings/settings.tsx";
import { Team } from "./team/team.tsx";
import { CiTab } from "./tenant-ci-tab.tsx";

const repositoryInRoute = (rest: ReadonlyArray<string>) =>
  rest.slice(0, 2).map(decodeURIComponent).join("/");

const optionalRepositoryInRoute = (rest: ReadonlyArray<string>) =>
  rest.length >= 2 ? repositoryInRoute(rest) : undefined;

export function TenantTab({
  me,
  tenant,
  tenantId,
  tab,
  role,
  rest,
}: {
  readonly me: Me;
  readonly tenant: Tenant;
  readonly tenantId: string;
  readonly tab: string;
  readonly role: "admin" | "member";
  readonly rest: ReadonlyArray<string>;
}) {
  if (tab === "ci" && rest.length === 5 && rest[2] === "crash") {
    return (
      <CrashPage
        tenantId={tenantId}
        repository={repositoryInRoute(rest)}
        reportId={Number(rest[3])}
        index={Number(rest[4])}
      />
    );
  }
  if (tab === "ci")
    return <CiTab tenantId={tenantId} repository={optionalRepositoryInRoute(rest)} />;
  if (tab === "setup") {
    return (
      <CiSetup
        tenantId={tenantId}
        role={role}
        actionRef={me.actionRef}
        repository={optionalRepositoryInRoute(rest)}
      />
    );
  }
  if (tab === "team") return <Team tenantId={tenantId} tenantLogin={tenant.login} role={role} />;
  if (tab === "tokens") return <Tokens tenantId={tenantId} role={role} />;
  if (tab === "rules") return <Rules tenantId={tenantId} role={role} />;
  return <Overview tenant={tenant} actionRef={me.actionRef} installUrl={me.installUrl} />;
}
