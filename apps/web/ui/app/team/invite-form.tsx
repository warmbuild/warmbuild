import { useState } from "react";
import { Button, Callout, Card, CodeBlock, Input, Select, Stack } from "../../primitives/index.ts";
import { call } from "../api.ts";
import { Problem } from "../hooks.tsx";

export function InviteForm({
  tenantId,
  tenantLogin,
  onCreated,
}: {
  readonly tenantId: string;
  readonly tenantLogin: string;
  readonly onCreated: () => void;
}) {
  const [repository, setRepository] = useState(`${tenantLogin}/`);
  const [note, setNote] = useState("");
  const [days, setDays] = useState("14");
  const [created, setCreated] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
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
      onCreated();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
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
            <Button type="submit" variant="primary" disabled={busy || repository.trim().length < 2}>
              {busy ? "Creating…" : "Create link"}
            </Button>
          </Stack>
          {created && (
            <Stack gap={2}>
              <Callout tone="success">
                Copy it now. Warmbuild keeps only its hash and can’t show it again. Anyone with the
                link can use it until it expires.
              </Callout>
              <CodeBlock name="invite link" code={created} secret copyLabel="Copy link" />
            </Stack>
          )}
          {error !== undefined && <Problem error={error} />}
        </Stack>
      </form>
    </Card>
  );
}
