import type { Me } from "@warmbuild/api";
import {
  Badge,
  PageHeader,
  SkeletonCard,
  Stack,
  TabLinks,
  TenantStatus,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { InviteOffer } from "./invites/invites.tsx";
import { TenantNotices, UnknownAccount } from "./tenant-notices.tsx";
import { TenantTab } from "./tenant-tab.tsx";

const TABS = [
  ["overview", "Overview"],
  ["setup", "Set up CI"],
  ["ci", "CI report"],
  ["team", "Team"],
  ["tokens", "API tokens"],
  ["rules", "Write rules"],
] as const;

export function TenantView({
  me,
  tenantId,
  tab,
  rest,
}: {
  readonly me: Me;
  readonly tenantId: string;
  readonly tab: string;
  readonly rest: ReadonlyArray<string>;
}) {
  const tenant = useLoad(() => call((c) => c.account.tenant({ params: { tenantId } })), [tenantId]);
  const summary = me.tenants.find((t) => t.id === tenantId);
  const role = me.isAdmin ? "admin" : (summary?.role ?? "member");
  if (tenant.error?.tag === "NotFound") return <UnknownAccount me={me} />;
  if (tenant.error) return <Problem error={tenant.error} onRetry={tenant.reload} />;
  if (!tenant.data) return <SkeletonCard rows={3} label="Loading the account" />;
  const t = tenant.data;
  return (
    <Stack gap={6}>
      <div>
        <PageHeader
          title={t.login}
          badges={
            <>
              <TenantStatus status={t.status} />
              {!t.installed && <Badge tone="error">App not installed</Badge>}
              {t.accountType === "User" && <Badge>Personal</Badge>}
            </>
          }
        />
        <TabLinks
          label="Account sections"
          current={tab}
          items={TABS.map(([id, label]) => ({ id, label, href: `#/t/${tenantId}/${id}` }))}
        />
      </div>
      {me.invite && role === "admin" && !t.inviteCode && t.status !== "revoked" && (
        <InviteOffer invite={me.invite} tenant={t} onRedeemed={tenant.reload} />
      )}
      <TenantNotices tenant={t} installUrl={me.installUrl} />
      <TenantTab me={me} tenant={t} tenantId={tenantId} tab={tab} role={role} rest={rest} />
    </Stack>
  );
}
