import type { Developer } from "@warmbuild/api";
import {
  Avatar,
  Badge,
  Button,
  HitRate,
  Stack,
  Table,
  Text,
  Truncate,
  TwoLine,
} from "../../primitives/index.ts";
import { count, date, dateTime } from "../format.ts";

const ACCESS: Record<
  Developer["access"],
  { label: string; tone: "neutral" | "accent" | "success" | "warning"; title: string }
> = {
  admin: { label: "Admin", tone: "accent", title: "Admin of the account on GitHub" },
  member: { label: "Member", tone: "neutral", title: "Member of the organisation on GitHub" },
  github: {
    label: "GitHub access",
    tone: "success",
    title: "Collaborator on the repository on GitHub, checked daily",
  },
  invite: { label: "Invite", tone: "warning", title: "Signed in with an invite link" },
  former: {
    label: "No access",
    tone: "neutral",
    title: "Had access before; GitHub or the invite no longer grants it",
  },
};

export function DevelopersTable({
  developers,
  statsAvailable,
  canManage,
  onRevoke,
  onRestore,
}: {
  readonly developers: ReadonlyArray<Developer>;
  readonly statsAvailable: boolean;
  readonly canManage: boolean;
  readonly onRevoke: (developer: Developer) => void;
  readonly onRestore: (developer: Developer) => void;
}) {
  return (
    <Table
      caption="Developers"
      stackOnMobile
      rows={developers}
      rowKey={(d) => d.userId}
      note={
        statsAvailable
          ? "Builds and hit rate: the last 30 days, from each developer’s Macs."
          : "Build statistics are unavailable right now."
      }
      columns={[
        {
          key: "who",
          header: "Developer",
          truncate: true,
          cell: (d) => (
            <Stack direction="row" gap={2} align="center">
              <Avatar src={d.avatarUrl} login={d.login} />
              <TwoLine
                top={<Truncate text={d.login} />}
                bottom={
                  <Truncate
                    text={
                      d.repositories.length > 0
                        ? d.repositories.map((r) => (r === "*" ? "all repositories" : r)).join(", ")
                        : d.access === "admin" || d.access === "member"
                          ? "all repositories"
                          : "–"
                    }
                  />
                }
              />
            </Stack>
          ),
        },
        {
          key: "access",
          header: "Access",
          shrink: true,
          cell: (d) =>
            d.revoked ? (
              <Badge tone="error" title="Revoked on this page">
                Revoked
              </Badge>
            ) : (
              <Badge tone={ACCESS[d.access].tone} title={ACCESS[d.access].title}>
                {ACCESS[d.access].label}
                {d.accessUntil ? ` until ${date(d.accessUntil)}` : ""}
              </Badge>
            ),
        },
        {
          key: "last",
          header: "Last build",
          numeric: true,
          cell: (d) =>
            d.lastBuildAt === null ? (
              <Text as="span" tone="subtle">
                –
              </Text>
            ) : (
              dateTime(d.lastBuildAt)
            ),
        },
        {
          key: "builds",
          header: "Builds",
          numeric: true,
          hideOnMobile: true,
          cell: (d) => count(d.builds),
        },
        {
          key: "rate",
          header: "Hit rate",
          numeric: true,
          cell: (d) => <HitRate hits={d.hits} misses={d.misses} />,
        },
        {
          key: "used",
          header: "Token last used",
          numeric: true,
          hideOnMobile: true,
          cell: (d) =>
            d.lastUsedAt === null ? (
              <Text as="span" tone="subtle">
                Never
              </Text>
            ) : (
              date(d.lastUsedAt)
            ),
        },
        {
          key: "actions",
          header: <span className="sr-only">Actions</span>,
          shrink: true,
          align: "right",
          hidden: !canManage,
          cell: (d) =>
            d.access === "admin" ? null : d.revoked ? (
              <Button size="sm" onClick={() => onRestore(d)} aria-label={`Restore ${d.login}`}>
                Restore
              </Button>
            ) : (
              <Button
                size="sm"
                variant="danger"
                onClick={() => onRevoke(d)}
                aria-label={`Revoke ${d.login}`}
              >
                Revoke
              </Button>
            ),
        },
      ]}
    />
  );
}
