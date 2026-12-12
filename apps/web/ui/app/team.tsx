import type { Developer, Invite } from "@warmbuild/api";
import { useState } from "react";
import {
  Avatar,
  Badge,
  Button,
  HitRate,
  Callout,
  Card,
  CodeBlock,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  Select,
  Skeleton,
  SkeletonCard,
  Stack,
  Table,
  Text,
  Truncate,
  TwoLine,
  useConfirm,
  useToast,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { count, date, dateTime, plural } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const installLine = () => `curl -fsSL ${window.location.origin}/install.sh | sh`;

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

/** Who uses the cache on their Macs, how well it serves them, and who may. */
export function Team({
  tenantId,
  tenantLogin,
  role,
}: {
  readonly tenantId: string;
  readonly tenantLogin: string;
  readonly role: "admin" | "member";
}) {
  const team = useLoad(() => call((c) => c.account.team({ params: { tenantId } })), [tenantId]);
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
      toast(message(e), "error");
    }
  };
  const restore = async (d: Developer) => {
    try {
      await call((c) => c.account.restoreDeveloper({ params: { tenantId, userId: d.userId } }));
      toast(`Restored ${d.login}. They sign in again with warmbuild login.`, "success");
      team.reload();
    } catch (e) {
      toast(message(e), "error");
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
          <Table
            caption="Developers"
            stackOnMobile
            rows={team.data.developers}
            rowKey={(d) => d.userId}
            note={
              team.data.statsAvailable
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
                              ? d.repositories
                                  .map((r) => (r === "*" ? "all repositories" : r))
                                  .join(", ")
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
                hidden: role !== "admin",
                cell: (d) =>
                  d.access === "admin" ? null : d.revoked ? (
                    <Button
                      size="sm"
                      onClick={() => void restore(d)}
                      aria-label={`Restore ${d.login}`}
                    >
                      Restore
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => void revoke(d)}
                      aria-label={`Revoke ${d.login}`}
                    >
                      Revoke
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
      <Invites tenantId={tenantId} tenantLogin={tenantLogin} role={role} />
      <Card
        title="Tell the team"
        description="Paste this into the team chat. It is also what warmbuild invite prints."
      >
        <CodeBlock name="message" code={teamMessage()} copyLabel="Copy message" />
      </Card>
    </Stack>
  );
}

const teamMessage = () =>
  `Our Xcode builds can reuse what CI already compiled (Warmbuild, read-only). Once, in the repository:\n\n  ${installLine()}\n\nIt installs the warmbuild CLI, signs you in with GitHub (your access to the repository is enough) and starts the cache. Check it with: warmbuild status`;

function Invites({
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
  );
  const [repository, setRepository] = useState(`${tenantLogin}/`);
  const [note, setNote] = useState("");
  const [days, setDays] = useState("14");
  const [created, setCreated] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const { dialog, confirm } = useConfirm();
  const toast = useToast();
  const create = async () => {
    setError(undefined);
    setBusy(true);
    try {
      const r = await call((c) =>
        c.account.createInvite({
          params: { tenantId },
          payload: {
            repository: repository.trim(),
            note: note.trim(),
            expiresInDays: Number(days),
          },
        }),
      );
      setCreated(r.url);
      setNote("");
      invites.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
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
      toast(message(e), "error");
    }
  };
  const live = (i: Invite) => !i.revoked && i.expiresAt > Date.now();
  return (
    <>
      {dialog}
      {role === "admin" && (
        <Card
          title="Invite link"
          description="For people without GitHub access to the repository, such as contractors. They sign in with GitHub through the link and read the cache until it expires or you revoke it."
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <Stack gap={4}>
              <Stack direction="row" gap={3} align="end" wrap>
                <Input
                  width="grow"
                  label="Repository"
                  mono
                  value={repository}
                  onChange={(e) => setRepository(e.target.value)}
                  placeholder={`${tenantLogin}/app or *`}
                  maxLength={200}
                />
                <Input
                  width="grow"
                  label="Note"
                  placeholder="e.g. Contractor, design team"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={120}
                />
                <Select
                  width={140}
                  label="Expires"
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                  options={[
                    { value: "7", label: "7 days" },
                    { value: "14", label: "14 days" },
                    { value: "30", label: "30 days" },
                    { value: "90", label: "90 days" },
                  ]}
                />
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy || repository.trim().length < 2}
                >
                  {busy ? "Creating…" : "Create link"}
                </Button>
              </Stack>
              {created && (
                <Stack gap={2}>
                  <Callout tone="success">
                    Copy it now. Warmbuild keeps only its hash and can’t show it again. Anyone with
                    the link can use it until it expires.
                  </Callout>
                  <CodeBlock name="invite link" code={created} secret copyLabel="Copy link" />
                </Stack>
              )}
              {error !== undefined && <Problem error={error} />}
            </Stack>
          </form>
        </Card>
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

/** /app/#/invite/<code>: the signed-in user takes up an invite, then installs. */
export function RedeemInvite({ code }: { readonly code: string }) {
  // Opening the link changes nothing: the invite is taken up on a click, so a link someone sends
  // cannot attach this GitHub account to their account unseen.
  const [accepted, setAccepted] = useState(false);
  if (!accepted) {
    return (
      <Stack gap={4}>
        <PageHeader
          title="Invite link"
          description="Accepting gives you read-only access to an account’s build cache. Its admins then see your GitHub login on their team page."
        />
        <div>
          <Button variant="primary" onClick={() => setAccepted(true)}>
            Accept the invite
          </Button>
        </div>
      </Stack>
    );
  }
  return <RedeemedInvite code={code} />;
}

function RedeemedInvite({ code }: { readonly code: string }) {
  const result = useLoad(() => call((c) => c.account.redeemInvite({ payload: { code } })), [code]);
  if (result.error) {
    return (
      <Stack gap={4}>
        <PageHeader title="Invite link" />
        <Problem error={result.error} />
      </Stack>
    );
  }
  if (!result.data) return <SkeletonCard rows={2} label="Opening the invite" />;
  const r = result.data;
  return (
    <Stack gap={6}>
      <PageHeader
        title={`You can use ${r.tenant}’s build cache`}
        description={`Read-only, for ${r.repository === "*" ? `all of ${r.tenant}’s repositories` : r.repository}, until ${date(r.expiresAt)}.`}
      />
      <Card
        title="Set up your Mac"
        description="In your checkout of the repository, run this once. It installs the warmbuild CLI, signs you in with the same GitHub account and starts the cache."
      >
        <Stack gap={3}>
          <CodeBlock name="Terminal" code={`curl -fsSL ${r.webUrl}/install.sh | sh`} />
          <Text size="sm" tone="muted">
            Already installed? Run <code>warmbuild login</code>, then <code>warmbuild status</code>.
          </Text>
          <div>
            <LinkButton href="/docs/" size="sm">
              Read the docs
            </LinkButton>
          </div>
        </Stack>
      </Card>
    </Stack>
  );
}
