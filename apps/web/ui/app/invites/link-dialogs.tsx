import type { InviteLink } from "@warmbuild/api";
import { useState } from "react";
import {
  Button,
  Dialog,
  Input,
  SkeletonTable,
  Stack,
  Table,
  TenantStatus,
  Text,
  TwoLine,
} from "../../primitives/index.ts";
import { call, errorMessage } from "../api.ts";
import { date, usd } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";

export function NewLinkDialog({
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
      setError(errorMessage(e));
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

export function RedemptionsDialog({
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
