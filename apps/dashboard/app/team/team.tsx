import type { Developer } from "@warmbuild/api";
import { Card, CodeBlock, EmptyState, Skeleton, Stack, useConfirm, useToast } from "@warmbuild/ui";
import { call, errorMessage } from "../api.ts";
import { Problem, useLoad } from "../hooks.tsx";
import { DevelopersTable } from "./developers.tsx";
import { Invites } from "./invites.tsx";

const installLine = () => `curl -fsSL ${window.location.origin}/install.sh | sh`;

export function Team({
  tenantId,
  tenantLogin,
  role,
}: {
  readonly tenantId: string;
  readonly tenantLogin: string;
  readonly role: "admin" | "member";
}) {
  const team = useLoad(
    () => call((c) => c.account.team({ params: { tenantId } })),
    [tenantId],
    `team:${tenantId}`,
  );
  const { dialog, confirm } = useConfirm();
  const toast = useToast();
  const revoke = async (d: Developer) => {
    const ok = await confirm({
      title: `Revoke ${d.login}?`,
      description:
        "Their Macs stop reading the cache within two hours and they cannot sign in again for this account, whatever GitHub says, until you restore them. Their builds keep working, without the cache.",
      confirmLabel: "Revoke access",
      danger: true,
    });
    if (!ok) return;
    try {
      await call((c) => c.account.revokeDeveloper({ params: { tenantId, userId: d.userId } }));
      toast(`Revoked ${d.login}.`, "success");
      team.reload();
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };
  const restore = async (d: Developer) => {
    try {
      await call((c) => c.account.restoreDeveloper({ params: { tenantId, userId: d.userId } }));
      toast(`Restored ${d.login}. They sign in again with warmbuild login.`, "success");
      team.reload();
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };
  return (
    <Stack gap={6}>
      {dialog}
      <Card
        flush
        title="Developers"
        description={
          <>
            Anyone who can read a repository on GitHub gets read-only cache access for it with{" "}
            <code>warmbuild login</code>, no invitation needed; GitHub is asked again every day. CI
            alone writes.
          </>
        }
      >
        {team.error ? (
          <div className="card-pad">
            <Problem error={team.error} onRetry={team.reload} />
          </div>
        ) : !team.data ? (
          <div className="card-pad" role="status" aria-busy="true" aria-label="Loading the team">
            <Stack gap={3}>
              <Skeleton width="60%" />
              <Skeleton width="45%" />
            </Stack>
          </div>
        ) : team.data.developers.length === 0 ? (
          <EmptyState
            icon="inbox"
            title="Nobody yet"
            description={
              <>
                Teammates run <code>{installLine()}</code> in the repository; it signs them in with
                GitHub.
              </>
            }
          />
        ) : (
          <DevelopersTable
            developers={team.data.developers}
            statsAvailable={team.data.statsAvailable}
            canManage={role === "admin"}
            onRevoke={(developer) => void revoke(developer)}
            onRestore={(developer) => void restore(developer)}
          />
        )}
      </Card>
      <Invites tenantId={tenantId} tenantLogin={tenantLogin} role={role} />
      <Card
        title="Tell the team"
        description="Paste this into the team chat. It is also what warmbuild invite prints."
      >
        <CodeBlock wrap name="message" code={teamMessage()} copyLabel="Copy message" />
      </Card>
    </Stack>
  );
}

const teamMessage = () =>
  `Our Xcode builds can reuse what CI already compiled (Warmbuild, read-only). Once, in the repository:\n\n  ${installLine()}\n\nIt installs the warmbuild CLI, signs you in with GitHub (your access to the repository is enough) and starts the cache. Check it with: warmbuild status`;
