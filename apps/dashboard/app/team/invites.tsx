import type { Invite } from "@warmbuild/api";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Skeleton,
  Table,
  Truncate,
  TwoLine,
  useConfirm,
  useToast,
} from "@warmbuild/ui";
import { call, errorMessage } from "../api.ts";
import { date, plural } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";
import { InviteForm } from "./invite-form.tsx";

const live = (i: Invite) => !i.revoked && i.expiresAt > Date.now();

export function Invites({
  tenantId,
  tenantLogin,
  role,
}: {
  readonly tenantId: string;
  readonly tenantLogin: string;
  readonly role: "admin" | "member";
}) {
  const invites = useLoad(
    () => call((c) => c.account.invites({ params: { tenantId } })),
    [tenantId],
    `team-invites:${tenantId}`,
  );
  const { dialog, confirm } = useConfirm();
  const toast = useToast();
  const revoke = async (i: Invite) => {
    const ok = await confirm({
      title: "Revoke this invite link?",
      description: `The link stops working, and everyone who signed in with it (${plural(i.uses, "person", "people")}) loses cache access.`,
      confirmLabel: "Revoke link",
      danger: true,
    });
    if (!ok) return;
    try {
      await call((c) => c.account.revokeInvite({ params: { tenantId, inviteId: i.id } }));
      toast("Revoked the invite link.", "success");
      invites.reload();
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };
  return (
    <>
      {dialog}
      {role === "admin" && (
        <InviteForm tenantId={tenantId} tenantLogin={tenantLogin} onCreated={invites.reload} />
      )}
      <Card flush title="Invite links">
        {invites.error ? (
          <div className="card-pad">
            <Problem error={invites.error} onRetry={invites.reload} />
          </div>
        ) : !invites.data ? (
          <div
            className="card-pad"
            role="status"
            aria-busy="true"
            aria-label="Loading invite links"
          >
            <Skeleton width="50%" />
          </div>
        ) : invites.data.length === 0 ? (
          <EmptyState
            icon="key"
            title="No invite links"
            description="Teammates with access to the repository on GitHub don’t need one."
          />
        ) : (
          <Table
            caption="Invite links"
            stackOnMobile
            rows={invites.data}
            rowKey={(i) => i.id}
            columns={[
              {
                key: "repo",
                header: "Repository",
                truncate: true,
                cell: (i) => (
                  <TwoLine
                    top={
                      <Truncate
                        mono
                        text={i.repository === "*" ? "all repositories" : i.repository}
                      />
                    }
                    bottom={<Truncate text={i.note || `by ${i.createdBy}`} />}
                  />
                ),
              },
              {
                key: "state",
                header: "State",
                shrink: true,
                cell: (i) =>
                  i.revoked ? (
                    <Badge tone="error">Revoked</Badge>
                  ) : live(i) ? (
                    <Badge tone="success">Active</Badge>
                  ) : (
                    <Badge>Expired</Badge>
                  ),
              },
              {
                key: "uses",
                header: "Used by",
                numeric: true,
                cell: (i) => plural(i.uses, "person", "people"),
              },
              { key: "expires", header: "Expires", numeric: true, cell: (i) => date(i.expiresAt) },
              {
                key: "actions",
                header: <span className="sr-only">Actions</span>,
                shrink: true,
                align: "right",
                hidden: role !== "admin",
                // Access through a link ends when the link expires, so only a live link has
                // anything left to revoke.
                cell: (i) =>
                  !live(i) ? null : (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => void revoke(i)}
                      aria-label={`Revoke the invite for ${i.repository}`}
                    >
                      Revoke
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
