import type { InviteLink } from "@warmbuild/api";
import {
  Badge,
  Button,
  CopyButton,
  Stack,
  Table,
  Text,
  type Tone,
  TwoLine,
} from "../../primitives/index.ts";
import { count, date, usd } from "../format.ts";

const STATUS_TONE: Record<InviteLink["status"], Tone | undefined> = {
  active: "success",
  expired: undefined,
  exhausted: "warning",
  disabled: "error",
};

export function InviteLinksTable({
  links,
  onShowRedemptions,
  onSetActive,
}: {
  readonly links: ReadonlyArray<InviteLink>;
  readonly onShowRedemptions: (link: InviteLink) => void;
  readonly onSetActive: (link: InviteLink, active: boolean) => void;
}) {
  return (
    <Table
      caption="Invite links"
      stackOnMobile
      rows={links}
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
              onClick={() => onShowRedemptions(l)}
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
                onClick={() => onSetActive(l, false)}
                aria-label={`Disable /r/${l.code}`}
              >
                Disable
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() => onSetActive(l, true)}
                aria-label={`Enable /r/${l.code}`}
              >
                Enable
              </Button>
            ),
        },
      ]}
    />
  );
}
