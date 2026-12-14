import { PageHeader, Stack, TabLinks } from "@warmbuild/ui";
import { AdminTenants, TenantsSkeleton } from "./tenants.tsx";
import { AuditLog, AuditLogSkeleton } from "./audit-log.tsx";
import { Growth, GrowthLoading } from "../growth/growth.tsx";
import { InviteLinks, InviteLinksSkeleton } from "../invites/invites.tsx";

function AdminHead({ tab }: { readonly tab: string }) {
  return (
    <div>
      <PageHeader
        title="Admin"
        description="Approve the accounts that installed the GitHub App, set their quotas, hand out invite links, and see who changed what."
      />
      <TabLinks
        label="Admin sections"
        current={tab}
        items={[
          { id: "tenants", label: "Accounts", href: "#/admin/tenants" },
          { id: "growth", label: "Growth", href: "#/admin/growth" },
          { id: "invites", label: "Invite links", href: "#/admin/invites" },
          { id: "audit", label: "Audit log", href: "#/admin/audit" },
        ]}
      />
    </div>
  );
}

function AdminTabLoading({ tab }: { readonly tab: string }) {
  switch (tab) {
    case "growth":
      return <GrowthLoading />;
    case "invites":
      return <InviteLinksSkeleton />;
    case "audit":
      return <AuditLogSkeleton />;
    default:
      return <TenantsSkeleton />;
  }
}

/** The admin page before the account is known: the same head, tabs and blocks as the loaded page,
 * so opening it doesn't swap one skeleton for another. */
export function AdminLoading({ tab }: { readonly tab: string }) {
  return (
    <Stack gap={6}>
      <AdminHead tab={tab} />
      <AdminTabLoading tab={tab} />
    </Stack>
  );
}

export function Admin({ tab }: { readonly tab: string }) {
  return (
    <Stack gap={6}>
      <AdminHead tab={tab} />
      {tab === "audit" ? (
        <AuditLog />
      ) : tab === "invites" ? (
        <InviteLinks />
      ) : tab === "growth" ? (
        <Growth />
      ) : (
        <AdminTenants />
      )}
    </Stack>
  );
}
