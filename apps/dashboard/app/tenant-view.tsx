import type { Me } from "@warmbuild/api";
import {
  Badge,
  PageHeader,
  Skeleton,
  SkeletonCard,
  SkeletonText,
  Stack,
  TabLinks,
  TenantStatus,
} from "@warmbuild/ui";
import { CiSkeleton } from "./ci/ci-skeleton.tsx";
import { tenantKey, tenantLoaders } from "./first-screen.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { OverviewSkeleton } from "./overview/overview.tsx";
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

const TITLE_WIDTH = 220;
const BADGE_WIDTH = 72;
const BADGE_HEIGHT = 20;

function TenantTabs({ tenantId, tab }: { readonly tenantId: string; readonly tab: string }) {
  return (
    <TabLinks
      label="Account sections"
      current={tab}
      items={TABS.map(([id, label]) => ({ id, label, href: `#/t/${tenantId}/${id}` }))}
    />
  );
}

function TabSkeleton({ tab }: { readonly tab: string }) {
  if (tab === "overview") return <OverviewSkeleton />;
  if (tab === "ci") return <CiSkeleton filters />;
  return <SkeletonCard rows={4} label="Loading the account" />;
}

/** An account's page before the account is known: the heading and the tabs, with the tab's own
 * skeleton under them, so the page keeps its shape when the account arrives. */
export function TenantLoading({
  tenantId,
  tab,
}: {
  readonly tenantId: string;
  readonly tab: string;
}) {
  return (
    <Stack gap={6}>
      <div>
        <PageHeader
          title={<SkeletonText width={TITLE_WIDTH} />}
          badges={<Skeleton width={BADGE_WIDTH} height={BADGE_HEIGHT} />}
        />
        <TenantTabs tenantId={tenantId} tab={tab} />
      </div>
      <TabSkeleton tab={tab} />
    </Stack>
  );
}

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
  const tenant = useLoad(tenantLoaders(tenantId).tenant, [tenantId], tenantKey("tenant", tenantId));
  const summary = me.tenants.find((t) => t.id === tenantId);
  const role = me.isAdmin ? "admin" : (summary?.role ?? "member");
  if (tenant.error?.tag === "NotFound") return <UnknownAccount me={me} />;
  if (tenant.error) return <Problem error={tenant.error} onRetry={tenant.reload} />;
  if (!tenant.data) return <TenantLoading tenantId={tenantId} tab={tab} />;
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
        <TenantTabs tenantId={tenantId} tab={tab} />
      </div>
      {me.invite && role === "admin" && !t.inviteCode && t.status !== "revoked" && (
        <InviteOffer invite={me.invite} tenant={t} onRedeemed={tenant.reload} />
      )}
      <TenantNotices tenant={t} installUrl={me.installUrl} />
      <TenantTab me={me} tenant={t} tenantId={tenantId} tab={tab} role={role} rest={rest} />
    </Stack>
  );
}
