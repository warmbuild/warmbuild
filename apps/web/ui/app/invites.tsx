import type { InviteLink, Tenant } from "@warmbuild/api";
import { useState } from "react";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  SkeletonTable,
  Stack,
  useToast,
} from "../primitives/index.ts";
import { call, errorMessage } from "./api.ts";
import { usd } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";
import { NewLinkDialog, RedemptionsDialog } from "./invites-link-dialogs.tsx";
import { InviteLinksTable } from "./invites-link-table.tsx";

const creditText = (cents: number) => (cents > 0 ? ` and ${usd(cents)} of credit` : "");

export function InviteWaiting({
  invite,
}: {
  readonly invite: { readonly code: string; readonly creditCents: number };
}) {
  return (
    <Callout tone="success">
      You came through the invite link <code>/r/{invite.code}</code>. Install the GitHub App and the
      account is approved right away{creditText(invite.creditCents)}.
    </Callout>
  );
}

export function InviteOffer({
  invite,
  tenant,
  onRedeemed,
}: {
  readonly invite: { readonly code: string; readonly creditCents: number };
  readonly tenant: Tenant;
  readonly onRedeemed: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const redeem = async () => {
    setBusy(true);
    try {
      await call((c) => c.account.redeemInviteLink({ params: { tenantId: tenant.id } }));
      toast(`Invite /r/${invite.code} redeemed for ${tenant.login}.`, "success");
      onRedeemed();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Callout tone="success">
      <Stack direction="row" gap={3} justify="between" wrap>
        <span>
          You came through the invite link <code>/r/{invite.code}</code>: redeem it for{" "}
          {tenant.login} for approval{creditText(invite.creditCents)}. Each account redeems one
          invite.
        </span>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void redeem()}>
          Redeem for {tenant.login}
        </Button>
      </Stack>
    </Callout>
  );
}

export function AutoApprove() {
  const settings = useLoad(() => call((c) => c.admin.settings()), []);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (settings.error) return <Problem error={settings.error} onRetry={settings.reload} />;
  if (!settings.data) return null;
  const on = settings.data.autoApprove;
  const toggle = async (autoApprove: boolean) => {
    setBusy(true);
    try {
      await call((c) => c.admin.setSettings({ payload: { autoApprove } }));
      toast(
        autoApprove
          ? "New accounts are approved automatically."
          : "New accounts now wait for your approval.",
        "success",
      );
      settings.reload();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      title="New accounts"
      description={
        on
          ? "Every new installation is approved right away, at the default quotas."
          : "New installations wait for you below. Invite links still approve the accounts that come through them."
      }
    >
      <Checkbox
        label="Approve new accounts automatically"
        checked={on}
        disabled={busy}
        onChange={(e) => void toggle(e.target.checked)}
      />
    </Card>
  );
}

export function InviteLinks() {
  const links = useLoad(() => call((c) => c.admin.inviteLinks()), []);
  const [creating, setCreating] = useState(false);
  const [showing, setShowing] = useState<InviteLink>();
  const toast = useToast();
  const setActive = async (l: InviteLink, active: boolean) => {
    try {
      await call((c) =>
        c.admin.setInviteLinkActive({ params: { linkId: l.id }, payload: { active } }),
      );
      toast(`/r/${l.code} ${active ? "enabled" : "disabled"}.`, "success");
      links.reload();
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };
  if (links.error) return <Problem error={links.error} onRetry={links.reload} />;
  if (!links.data) return <SkeletonTable rows={4} label="Loading invite links" />;
  return (
    <Stack gap={6}>
      {creating && (
        <NewLinkDialog
          onClose={() => setCreating(false)}
          onCreated={(l) => {
            setCreating(false);
            toast(`Created ${l.url}`, "success");
            links.reload();
          }}
        />
      )}
      {showing && <RedemptionsDialog link={showing} onClose={() => setShowing(undefined)} />}
      <Card
        flush
        title="Invite links"
        description="Hand out /r/<code>: accounts that install the GitHub App through a link are approved right away and get its credit. Each account redeems one link, ever."
        actions={
          <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
            New link
          </Button>
        }
      >
        {links.data.length === 0 ? (
          <EmptyState
            icon="inbox"
            title="No invite links yet"
            description="Create one per channel or person to see where accounts come from."
          />
        ) : (
          <InviteLinksTable
            links={links.data}
            onShowRedemptions={setShowing}
            onSetActive={(link, active) => void setActive(link, active)}
          />
        )}
      </Card>
    </Stack>
  );
}
