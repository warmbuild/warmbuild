import { PageHeader, Stack, TabLinks } from "../../primitives/index.ts";
import { AdminTenants } from "./tenants.tsx";
import { AuditLog } from "./audit-log.tsx";
import { Growth } from "../growth/growth.tsx";
import { InviteLinks } from "../invites/invites.tsx";

export function Admin({ tab }: { readonly tab: string }) {
  return (
    <Stack gap={6}>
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
