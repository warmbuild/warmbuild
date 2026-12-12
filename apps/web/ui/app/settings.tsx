import type { ApiToken, WriteRule } from "@warmbuild/api";
import { useState } from "react";
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  CodeBlock,
  EmptyState,
  Icon,
  Input,
  Select,
  Skeleton,
  SkeletonCard,
  Stack,
  Table,
  Text,
  Truncate,
  useConfirm,
  useToast,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { date } from "./format.ts";
import { Problem, useLoad } from "./hooks.tsx";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Tokens({
  tenantId,
  role,
}: {
  readonly tenantId: string;
  readonly role: "admin" | "member";
}) {
  const tokens = useLoad(() => call((c) => c.account.tokens({ params: { tenantId } })), [tenantId]);
  const [name, setName] = useState("");
  const [canWrite, setCanWrite] = useState(false);
  const [days, setDays] = useState("90");
  const [created, setCreated] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const { dialog, confirm } = useConfirm();
  const toast = useToast();
  const create = async () => {
    if (!name.trim()) return;
    setError(undefined);
    setBusy(true);
    try {
      const r = await call((c) =>
        c.account.createToken({
          params: { tenantId },
          payload: {
            name: name.trim(),
            canWrite,
            expiresInDays: days === "never" ? null : Number(days),
          },
        }),
      );
      setCreated(r.token);
      setName("");
      tokens.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (t: ApiToken) => {
    const ok = await confirm({
      title: `Revoke “${t.name}”?`,
      description: "Anything using this token stops reading the cache. This cannot be undone.",
      confirmLabel: "Revoke token",
      danger: true,
    });
    if (!ok) return;
    try {
      await call((c) => c.account.revokeToken({ params: { tenantId, tokenId: t.id } }));
      toast(`Revoked “${t.name}”.`, "success");
      tokens.reload();
    } catch (e) {
      toast(message(e), "error");
    }
  };
  return (
    <Stack gap={6}>
      {dialog}
      <Card
        title="New API token"
        description={
          <>
            For Macs and runners without GitHub OIDC: set <code>WARMBUILD_TOKEN</code>, or run{" "}
            <code>warmbuild login</code>. Tokens read only unless an account admin creates them with
            write access.
          </>
        }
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
                label="Name"
                placeholder="e.g. my laptop"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
              />
              <Select
                width={140}
                label="Expires"
                value={days}
                onChange={(e) => setDays(e.target.value)}
                options={[
                  { value: "30", label: "30 days" },
                  { value: "90", label: "90 days" },
                  { value: "365", label: "1 year" },
                  { value: "never", label: "No expiry" },
                ]}
              />
              {role === "admin" && (
                <Checkbox
                  label="Can write"
                  checked={canWrite}
                  onChange={(e) => setCanWrite(e.target.checked)}
                />
              )}
              <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
                {busy ? "Creating…" : "Create token"}
              </Button>
            </Stack>
            {created && (
              <Stack gap={2}>
                <Callout tone="success">
                  Copy it now. Warmbuild keeps only its hash and can’t show it again.
                </Callout>
                <CodeBlock name="WARMBUILD_TOKEN" code={created} secret copyLabel="Copy token" />
              </Stack>
            )}
            {error !== undefined && <Problem error={error} />}
          </Stack>
        </form>
      </Card>
      <Card flush title="Active tokens">
        {tokens.error ? (
          <div className="card-pad">
            <Problem error={tokens.error} onRetry={tokens.reload} />
          </div>
        ) : !tokens.data ? (
          <div className="card-pad" role="status" aria-busy="true" aria-label="Loading tokens">
            <Stack gap={3}>
              <Skeleton width="60%" />
              <Skeleton width="45%" />
            </Stack>
          </div>
        ) : tokens.data.length === 0 ? (
          <EmptyState
            icon="key"
            title="No tokens yet"
            description="Create one above for a Mac or a self-hosted runner."
          />
        ) : (
          <Table
            caption="Active tokens"
            stackOnMobile
            rows={tokens.data}
            rowKey={(t) => t.id}
            columns={[
              {
                key: "name",
                header: "Name",
                truncate: true,
                cell: (t) => <Truncate text={t.name} />,
              },
              {
                key: "access",
                header: "Access",
                shrink: true,
                cell: (t) =>
                  t.canWrite ? <Badge tone="accent">Read + write</Badge> : <Badge>Read</Badge>,
              },
              {
                key: "by",
                header: "Created by",
                hideOnMobile: true,
                cell: (t) => (
                  <span className="tbl-trunc" style={{ maxWidth: 180 }} title={t.createdBy}>
                    {t.createdBy}
                  </span>
                ),
              },
              {
                key: "used",
                header: "Last used",
                numeric: true,
                hideOnMobile: true,
                cell: (t) =>
                  t.lastUsedAt === null ? (
                    <Text as="span" tone="subtle">
                      Never
                    </Text>
                  ) : (
                    date(t.lastUsedAt)
                  ),
              },
              {
                key: "expires",
                header: "Expires",
                numeric: true,
                cell: (t) =>
                  t.expiresAt ? (
                    date(t.expiresAt)
                  ) : (
                    <Text as="span" tone="subtle">
                      Never
                    </Text>
                  ),
              },
              {
                key: "actions",
                header: <span className="sr-only">Actions</span>,
                shrink: true,
                align: "right",
                hidden: role !== "admin",
                cell: (t) => (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void revoke(t)}
                    aria-label={`Revoke ${t.name}`}
                  >
                    Revoke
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

export function Rules({
  tenantId,
  role,
}: {
  readonly tenantId: string;
  readonly role: "admin" | "member";
}) {
  const rules = useLoad(() => call((c) => c.account.rules({ params: { tenantId } })), [tenantId]);
  const [draft, setDraft] = useState<Array<WriteRule>>();
  const [error, setError] = useState<string>();
  const toast = useToast();
  const [loadedRules, setLoadedRules] = useState<typeof rules.data>();
  if (rules.data !== loadedRules) {
    setLoadedRules(rules.data);
    if (rules.data) setDraft([...rules.data.rules]);
  }
  if (rules.error) return <Problem error={rules.error} onRetry={rules.reload} />;
  if (!draft) return <SkeletonCard rows={3} label="Loading write rules" />;
  const editable = role === "admin";
  const set = (i: number, patch: Partial<WriteRule>) =>
    setDraft(draft.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    setError(undefined);
    try {
      await call((c) =>
        c.account.setRules({
          params: { tenantId },
          payload: {
            rules: draft.map((r) => ({ repository: r.repository.trim(), ref: r.ref.trim() })),
          },
        }),
      );
      toast("Saved. The cache applies new rules within a minute.", "success");
      rules.reload();
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <Card
      title="Who writes to the cache"
      description={
        <>
          A CI run writes when a rule matches its repository and ref; every other run only reads.
          Pull requests never write. <code>@default</code> means the repository’s default branch,
          and <code>*</code> matches anything. With no rules, each repository’s default branch
          writes.
        </>
      }
      footer={editable ? undefined : "Only an admin of the account can change these."}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Stack gap={3}>
          {draft.length === 0 && (
            <Text size="sm" tone="muted">
              No rules: the default applies (<code>*</code> on <code>@default</code>).
            </Text>
          )}
          {draft.map((r, i) => (
            <Stack key={i} direction="row" gap={2} align="end" wrap>
              <Input
                width="grow"
                label="Repository"
                hideLabel={i > 0}
                mono
                value={r.repository}
                disabled={!editable}
                onChange={(e) => set(i, { repository: e.target.value })}
                placeholder="owner/repo or owner/*"
              />
              <Input
                width="grow"
                label="Ref"
                hideLabel={i > 0}
                mono
                value={r.ref}
                disabled={!editable}
                onChange={(e) => set(i, { ref: e.target.value })}
                placeholder="@default or refs/heads/release/*"
              />
              {editable && (
                <Button
                  variant="ghost"
                  icon
                  onClick={() => setDraft(draft.filter((_, j) => j !== i))}
                  aria-label={`Remove rule ${i + 1}`}
                  title="Remove rule"
                >
                  <Icon name="x" />
                </Button>
              )}
            </Stack>
          ))}
          {editable && (
            <Stack direction="row" gap={2}>
              <Button onClick={() => setDraft([...draft, { repository: "*", ref: "@default" }])}>
                <Icon name="plus" />
                Add rule
              </Button>
              <Button type="submit" variant="primary">
                Save rules
              </Button>
            </Stack>
          )}
          {error && <Callout tone="error">{error}</Callout>}
        </Stack>
      </form>
    </Card>
  );
}
