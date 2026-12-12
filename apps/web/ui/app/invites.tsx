import type { InviteLink, Tenant } from "@warmbuild/api";
import { useState } from "react";
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  CopyButton,
  Dialog,
  EmptyState,
  Input,
  SkeletonTable,
  Stack,
  Table,
  TenantStatus,
  Text,
  type Tone,
  TwoLine,
  useToast,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { count, date, usd } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const STATUS_TONE: Record<InviteLink["status"], Tone | undefined> = {
  active: "success",
  expired: undefined,
  exhausted: "warning",
  disabled: "error",
};

const creditText = (cents: number) => (cents > 0 ? ` and ${usd(cents)} of credit` : "");

/** Before the first install: what the invite this browser came through will do. */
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

/** An account the invite was not redeemed for yet: redeem it there, by choice. */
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
      toast(message(e), "error");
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

/** The account's credit balance and where it came from. Hidden while there is none. */
export function CreditsCard({ tenant }: { readonly tenant: Tenant }) {
  const credits = useLoad(
    () => call((c) => c.account.credits({ params: { tenantId: tenant.id } })),
    [tenant.id],
  );
  if (credits.error) return <Problem error={credits.error} onRetry={credits.reload} />;
  if (!credits.data || (credits.data.entries.length === 0 && !tenant.inviteCode)) return null;
  const { balanceCents, entries } = credits.data;
  return (
    <Card
      flush={entries.length > 0}
      title="Credits"
      description={
        <>
          Balance {usd(balanceCents)}. Nothing is charged yet; credit counts against usage once
          billing starts.
          {tenant.inviteCode && (
            <>
              {" "}
              The account joined through <code>/r/{tenant.inviteCode}</code>.
            </>
          )}
        </>
      }
    >
      {entries.length > 0 && (
        <Table
          caption="Credit history"
          dense
          rows={entries}
          rowKey={(e) => e.id}
          columns={[
            {
              key: "what",
              header: "From",
              truncate: true,
              cell: (e) =>
                e.reason === "invite" ? (
                  <>
                    Invite link <code>/r/{e.inviteCode}</code>
                  </>
                ) : (
                  e.note || e.reason
                ),
            },
            { key: "amount", header: "Amount", numeric: true, cell: (e) => usd(e.amountCents) },
            { key: "at", header: "Date", numeric: true, cell: (e) => date(e.createdAt) },
          ]}
        />
      )}
    </Card>
  );
}

/** The site-wide switch: approve every new installation, or review each one. */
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
      toast(message(e), "error");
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
      toast(message(e), "error");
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
          <Table
            caption="Invite links"
            stackOnMobile
            rows={links.data}
            rowKey={(l) => l.id}
            columns={[
              {
                key: "link",
                header: "Link",
                truncate: true,
                cell: (l) => (
                  <TwoLine
                    top={
                      <Stack direction="row" gap={1} align="center">
                        <code>/r/{l.code}</code>
                        <CopyButton text={l.url} label={`Copy ${l.url}`} />
                      </Stack>
                    }
                    bottom={l.label || "no label"}
                  />
                ),
              },
              {
                key: "status",
                header: "Status",
                shrink: true,
                cell: (l) => <Badge tone={STATUS_TONE[l.status]}>{l.status}</Badge>,
              },
              {
                key: "credit",
                header: "Credit",
                numeric: true,
                cell: (l) =>
                  l.creditCents > 0 ? (
                    usd(l.creditCents)
                  ) : (
                    <Text as="span" tone="subtle">
                      none
                    </Text>
                  ),
              },
              {
                key: "used",
                header: "Redeemed",
                numeric: true,
                cell: (l) => (
                  <button
                    type="button"
                    className="link"
                    onClick={() => setShowing(l)}
                    aria-label={`Accounts that redeemed /r/${l.code}`}
                  >
                    {count(l.redemptions)} / {count(l.maxRedemptions)}
                  </button>
                ),
              },
              {
                key: "expires",
                header: "Expires",
                numeric: true,
                hideOnMobile: true,
                cell: (l) =>
                  l.expiresAt ? (
                    date(l.expiresAt)
                  ) : (
                    <Text as="span" tone="subtle">
                      never
                    </Text>
                  ),
              },
              {
                key: "actions",
                header: <span className="sr-only">Actions</span>,
                shrink: true,
                align: "right",
                cell: (l) =>
                  l.disabledAt === null ? (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => void setActive(l, false)}
                      aria-label={`Disable /r/${l.code}`}
                    >
                      Disable
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => void setActive(l, true)}
                      aria-label={`Enable /r/${l.code}`}
                    >
                      Enable
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </Stack>
  );
}

function NewLinkDialog({
  onClose,
  onCreated,
}: {
  readonly onClose: () => void;
  readonly onCreated: (l: InviteLink) => void;
}) {
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [credit, setCredit] = useState("0");
  const [max, setMax] = useState("30");
  const [days, setDays] = useState("");
  const [error, setError] = useState<string>();
  const save = async () => {
    const creditCents = Math.round(Number(credit || "0") * 100);
    const maxRedemptions = Number(max);
    const expiresInDays = days.trim() ? Number(days) : null;
    if (!Number.isFinite(creditCents) || creditCents < 0)
      return setError("Credit is an amount in dollars, 0 or more.");
    if (!Number.isInteger(maxRedemptions) || maxRedemptions < 1)
      return setError("Max accounts is a whole number, 1 or more.");
    if (expiresInDays !== null && (!Number.isInteger(expiresInDays) || expiresInDays < 1))
      return setError("Expiry is a whole number of days, or empty for none.");
    try {
      onCreated(
        await call((c) =>
          c.admin.createInviteLink({
            payload: {
              code: code.trim(),
              label: label.trim(),
              creditCents,
              maxRedemptions,
              expiresInDays,
            },
          }),
        ),
      );
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      onSubmit={save}
      title="New invite link"
      description="Accounts that install through it are approved right away, and the link is kept on the account for attribution."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            Create link
          </Button>
        </>
      }
    >
      <Stack gap={3}>
        <Input
          label="Code"
          mono
          placeholder="generated, or e.g. iosdevweekly"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          maxLength={40}
          hint="3–40 letters, digits and dashes. The link is /r/<code>."
        />
        <Input
          label="Label"
          placeholder="e.g. twitter, ios-dev-slack, jane"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={120}
          hint="Where the link went out. Only you see it."
        />
        <Input
          label="Credit, USD"
          inputMode="decimal"
          value={credit}
          onChange={(e) => setCredit(e.target.value)}
          hint="Credited once per account. 0 for attribution only."
        />
        <Input
          label="Max accounts"
          inputMode="numeric"
          value={max}
          onChange={(e) => setMax(e.target.value)}
        />
        <Input
          label="Expires after, days"
          inputMode="numeric"
          placeholder="never"
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
        {error && (
          <Text tone="error" size="sm">
            {error}
          </Text>
        )}
      </Stack>
    </Dialog>
  );
}

function RedemptionsDialog({
  link,
  onClose,
}: {
  readonly link: InviteLink;
  readonly onClose: () => void;
}) {
  const rows = useLoad(
    () => call((c) => c.admin.inviteLinkRedemptions({ params: { linkId: link.id } })),
    [link.id],
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title={`/r/${link.code}`}
      description={link.label || undefined}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {rows.error ? (
        <Problem error={rows.error} onRetry={rows.reload} />
      ) : !rows.data ? (
        <SkeletonTable rows={3} label="Loading redemptions" />
      ) : rows.data.length === 0 ? (
        <Text tone="muted">No account has redeemed this link yet.</Text>
      ) : (
        <Table
          caption={`Accounts that redeemed /r/${link.code}`}
          dense
          rows={rows.data}
          rowKey={(r) => r.tenantId}
          columns={[
            {
              key: "account",
              header: "Account",
              truncate: true,
              cell: (r) => (
                <TwoLine
                  top={
                    <a className="link" href={`#/t/${r.tenantId}`} onClick={onClose}>
                      {r.login}
                    </a>
                  }
                  bottom={`by ${r.userLogin ?? r.userId}`}
                />
              ),
            },
            {
              key: "status",
              header: "Status",
              shrink: true,
              cell: (r) => <TenantStatus status={r.status} />,
            },
            { key: "credit", header: "Credit", numeric: true, cell: (r) => usd(r.creditCents) },
            { key: "at", header: "When", numeric: true, cell: (r) => date(r.createdAt) },
          ]}
        />
      )}
    </Dialog>
  );
}
