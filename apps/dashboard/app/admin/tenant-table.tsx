import { Button, MiniMeter, PixelMark, Stack, Table, TenantStatus, TwoLine } from "@warmbuild/ui";
import type { AdminTenant, TenantDecision } from "./tenants.tsx";
import { bytes, count } from "../format.ts";

const since = (ms: number) =>
  new Date(ms).toLocaleDateString(
    undefined,
    new Date(ms).getFullYear() === new Date().getFullYear()
      ? { month: "short", day: "numeric" }
      : { year: "numeric", month: "short", day: "numeric" },
  );

interface TenantActions {
  readonly onEditQuotas: (tenant: AdminTenant) => void;
  readonly onSetStatus: (tenant: AdminTenant, status: TenantDecision) => void;
}

export function AdminTenantTable({
  rows,
  onEditQuotas,
  onSetStatus,
}: TenantActions & { readonly rows: ReadonlyArray<AdminTenant> }) {
  return (
    <Table
      caption="Accounts"
      stackOnMobile
      rows={rows}
      rowKey={(t) => t.id}
      columns={[
        {
          key: "account",
          header: "Account",
          truncate: true,
          cell: (t) => <TenantName tenant={t} />,
        },
        {
          key: "status",
          header: "Status",
          shrink: true,
          cell: (t) => <TenantStatus status={t.status} />,
        },
        {
          key: "members",
          header: "Members",
          numeric: true,
          hideOnMobile: true,
          cell: (t) => count(t.members),
        },
        {
          key: "egress",
          header: "Downloads this month",
          align: "right",
          shrink: true,
          cell: (t) => (
            <MiniMeter
              label={`Downloads for ${t.login}`}
              value={t.usage.egressBytes}
              max={t.quotas.egressBytes}
              format={bytes}
            />
          ),
        },
        {
          key: "since",
          header: "Since",
          numeric: true,
          hideOnMobile: true,
          cell: (t) => (
            <span title={new Date(t.createdAt).toLocaleString()}>{since(t.createdAt)}</span>
          ),
        },
        {
          key: "actions",
          header: <span className="sr-only">Actions</span>,
          shrink: true,
          align: "right",
          cell: (t) => (
            <TenantButtons tenant={t} onEditQuotas={onEditQuotas} onSetStatus={onSetStatus} />
          ),
        },
      ]}
    />
  );
}

function TenantName({ tenant: t }: { readonly tenant: AdminTenant }) {
  return (
    <Stack direction="row" gap={3} align="center">
      <PixelMark seed={t.login} />
      <TwoLine
        top={
          <a className="link" href={`#/t/${t.id}`} title={t.login}>
            {t.login}
          </a>
        }
        bottom={
          <>
            {t.accountType === "User" ? "Personal account" : t.accountType}
            {t.inviteCode && <> · via /r/{t.inviteCode}</>}
            {!t.installed && (
              <>
                {" "}
                ·{" "}
                <span className="tbl-sub" data-tone="warning">
                  app not installed
                </span>
              </>
            )}
            {t.overQuota && (
              <>
                {" "}
                ·{" "}
                <span className="tbl-sub" data-tone="error">
                  over {t.overQuota} quota
                </span>
              </>
            )}
          </>
        }
      />
    </Stack>
  );
}

function TenantButtons({
  tenant: t,
  onEditQuotas,
  onSetStatus,
}: TenantActions & { readonly tenant: AdminTenant }) {
  return (
    <Stack direction="row" gap={2} justify="end">
      <Button
        size="sm"
        variant="ghost"
        onClick={() => onEditQuotas(t)}
        aria-label={`Edit quotas for ${t.login}`}
      >
        Quotas
      </Button>
      {t.status === "approved" ? (
        <Button
          size="sm"
          variant="danger"
          wide
          onClick={() => onSetStatus(t, "revoked")}
          aria-label={`Revoke ${t.login}`}
        >
          Revoke
        </Button>
      ) : (
        <Button
          size="sm"
          variant={t.status === "pending" ? "primary" : "secondary"}
          wide
          onClick={() => onSetStatus(t, "approved")}
          aria-label={`Approve ${t.login}`}
        >
          Approve
        </Button>
      )}
    </Stack>
  );
}
