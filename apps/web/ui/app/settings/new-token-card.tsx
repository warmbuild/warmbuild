import { useState } from "react";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  CodeBlock,
  Input,
  Select,
  Stack,
} from "../../primitives/index.ts";
import { call } from "../api.ts";
import { Problem } from "../hooks.tsx";

export function NewTokenCard({
  tenantId,
  role,
  onCreated,
}: {
  readonly tenantId: string;
  readonly role: "admin" | "member";
  readonly onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [canWrite, setCanWrite] = useState(false);
  const [days, setDays] = useState("90");
  const [created, setCreated] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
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
      onCreated();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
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
  );
}
